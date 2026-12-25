import { randomUUID } from "node:crypto";
import type { LocalizationGeminiPricingPolicy, LocalizationGeminiPricingSettings } from "@hu/types";
import { MongoServerError, type ClientSession } from "mongodb";

import { MONGO_COLLECTIONS } from "../../infrastructure/mongodb/mongo-collections.js";
import { getMongoCollection } from "../../infrastructure/mongodb/mongo-database.js";
import { runMongoTransaction } from "../../infrastructure/mongodb/mongo-transaction.js";
import { AdministrationValidationError } from "../administration/administration.errors.js";
import { listAdministrationAuditsForTarget, record } from "../administration/audit.service.js";
import { WebUiMessagePackRevisionConflictError } from "./web-ui-message-pack.errors.js";

export const WEB_UI_PREPARATION_GEMINI_MODEL = "gemini-3.5-flash-lite";
const MODEL = WEB_UI_PREPARATION_GEMINI_MODEL;
const MODEL_CARD = `https://ai.google.dev/gemini-api/docs/models/${MODEL}`;
const PRICING_PAGE = "https://ai.google.dev/gemini-api/docs/pricing";
const AUDIT_TARGET = { targetType: "localization_gemini_pricing", targetId: MODEL };
export const WEB_UI_GEMINI_PRICING_BASELINE: LocalizationGeminiPricingPolicy = Object.freeze({
  model: MODEL,
  inputMicrosPerMillion: 300_000,
  generatedMicrosPerMillion: 2_500_000,
  sourceUrl: MODEL_CARD,
  verifiedOn: "2026-12-24",
  verifyBy: "2027-01-01",
});

type PricingDocument = {
  _id: string;
  revision: string;
  policy: LocalizationGeminiPricingPolicy;
  recoveryAdmissionRevision?: number;
};

const collection = () => getMongoCollection<PricingDocument>(MONGO_COLLECTIONS.webUiGeminiPricingPolicy);
const policyFields = ["inputMicrosPerMillion", "generatedMicrosPerMillion", "sourceUrl", "verifiedOn", "verifyBy"] as const;
const revisionPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const utcDate = (now: number) => new Date(now).toISOString().slice(0, 10);

function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && utcDate(parsed) === value;
}

function validPrice(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function parsePolicy(value: unknown, now: number): LocalizationGeminiPricingPolicy | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { model, inputMicrosPerMillion, generatedMicrosPerMillion, sourceUrl, verifiedOn, verifyBy } =
    value as Record<string, unknown>;
  if (model !== MODEL || !validPrice(inputMicrosPerMillion) || !validPrice(generatedMicrosPerMillion) ||
      (sourceUrl !== MODEL_CARD && sourceUrl !== PRICING_PAGE) ||
      !isCalendarDate(verifiedOn) || verifiedOn > utcDate(now) ||
      !isCalendarDate(verifyBy) || verifyBy <= verifiedOn) return null;
  return { model, inputMicrosPerMillion, generatedMicrosPerMillion, sourceUrl, verifiedOn, verifyBy };
}

function settings(doc: PricingDocument | null, now: number): LocalizationGeminiPricingSettings {
  const revision = typeof doc?.revision === "string" && revisionPattern.test(doc.revision) ? doc.revision : null;
  const policy = revision ? parsePolicy(doc?.policy, now) : null;
  return {
    revision,
    status: !doc ? "missing" : !policy ? "invalid" : now >= Date.parse(policy.verifyBy) ? "expired" : "current",
    policy: policy ?? WEB_UI_GEMINI_PRICING_BASELINE,
  };
}

function readDocument(session?: ClientSession) {
  return collection().findOne({ _id: MODEL }, session ? { session } : {
    readConcern: { level: "majority" },
    readPreference: "primary",
  });
}

export async function readWebUiGeminiPricingSettings(): Promise<LocalizationGeminiPricingSettings> {
  return settings(await readDocument(), Date.now());
}

/** Orders paid content dispatch against pricing replacement without changing the configured policy. */
export async function fenceGeminiPricingForRecovery(
  revision: string, session: ClientSession,
): Promise<LocalizationGeminiPricingPolicy | null> {
  const current = settings(await readDocument(session), Date.now());
  if (current.status !== "current" || current.revision !== revision) return null;
  const touched = await collection().updateOne(
    { _id: MODEL, revision }, { $inc: { recoveryAdmissionRevision: 1 } }, { session },
  );
  return touched.matchedCount === 1 ? current.policy : null;
}

/** Install the last verified baseline at first production startup, never renew or restore edited pricing. */
export async function seedWebUiGeminiPricingBaseline(): Promise<void> {
  const baseline = WEB_UI_GEMINI_PRICING_BASELINE;
  if (Date.now() >= Date.parse(baseline.verifyBy) || await readDocument()) return;
  if ((await listAdministrationAuditsForTarget({ ...AUDIT_TARGET, limit: 1 })).length) return;
  try {
    await collection().insertOne({ _id: MODEL, revision: randomUUID(), policy: baseline }, {
      writeConcern: { w: "majority", j: true },
    });
  } catch (error) {
    if (!(error instanceof MongoServerError && error.code === 11000)) throw error;
  }
}

function summary(value: LocalizationGeminiPricingSettings) {
  if (value.status === "missing" || value.status === "invalid") return `Previous policy: ${value.status}`;
  const { inputMicrosPerMillion, generatedMicrosPerMillion, sourceUrl, verifiedOn, verifyBy } = value.policy;
  return `revision=${value.revision}; input=${inputMicrosPerMillion}; output+thinking=${generatedMicrosPerMillion} USD micros/1M tokens; source=${sourceUrl}; verifiedOn=${verifiedOn}; verifyBy=${verifyBy} UTC`;
}

/** Only the authorized admin endpoint supplies the actor. Pricing and audit commit together. */
export async function saveWebUiGeminiPricingSettings(
  actorParticipantId: string, value: unknown,
): Promise<LocalizationGeminiPricingSettings> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AdministrationValidationError("Pricing settings must be an object.");
  }
  const body = value as Record<string, unknown>;
  if (body.confirmedVerification !== true ||
      Object.keys(body).some((key) => key !== "revision" && key !== "confirmedVerification" &&
        !policyFields.some((field) => field === key))) {
    throw new AdministrationValidationError("Confirm that you verified the official Gemini pricing.");
  }
  if (!(body.revision === null || (typeof body.revision === "string" && revisionPattern.test(body.revision)))) {
    throw new AdministrationValidationError("Reload the pricing settings before saving.");
  }
  const policy = parsePolicy({ ...body, model: MODEL }, Date.now());
  if (!policy) {
    throw new AdministrationValidationError(
      "Enter positive USD rates (up to six decimal places), an official Gemini pricing or model URL, and valid UTC verification dates.",
    );
  }
  const conflict = () => new WebUiMessagePackRevisionConflictError("Gemini pricing changed. Reload the settings.");
  try {
    return await runMongoTransaction(async (session) => {
      const current = await readDocument(session);
      const now = Date.now();
      const before = settings(current, now);
      if (before.revision !== body.revision) throw conflict();
      if (Date.parse(policy.verifyBy) <= now) {
        throw new AdministrationValidationError("The next verification deadline must be in the future (00:00 UTC).");
      }
      if (before.status === "expired" && policy.verifiedOn <= before.policy.verifiedOn) {
        throw new AdministrationValidationError("Renewing expired pricing requires a newer verification date.");
      }
      const next = { _id: MODEL, revision: randomUUID(), policy };
      if (!current) await collection().insertOne(next, { session });
      else if (!(await collection().replaceOne({ _id: MODEL }, next, { session })).matchedCount) throw conflict();
      const after = settings(next, now);
      await record({
        ...AUDIT_TARGET,
        actorParticipantId,
        action: "localization.gemini_pricing.update",
        beforeSummary: summary(before),
        afterSummary: summary(after),
      }, session);
      return after;
    });
  } catch (error) {
    if (error instanceof MongoServerError && error.code === 11000 && error.keyValue?._id === MODEL) throw conflict();
    throw error;
  }
}
