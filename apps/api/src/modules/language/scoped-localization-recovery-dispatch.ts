import { normalizeLanguageRegistryLocaleKey, type LocalizationRecoveryIdentity } from "@hu/types";

import { MONGO_COLLECTIONS } from "../../infrastructure/mongodb/mongo-collections.js";
import { getMongoCollection } from "../../infrastructure/mongodb/mongo-database.js";
import { runMongoTransaction } from "../../infrastructure/mongodb/mongo-transaction.js";
import { fenceGeminiPricingForRecovery } from "../web-ui-message-packs/web-ui-gemini-pricing.js";
import { recoveryBasis, recoveryTerminologyBasis, recoveryUsdMicros } from "./scoped-localization-recovery-contract.js";
import { approvedRecoveryModel, inspectScopedRecovery } from "./scoped-localization-recovery-evidence.js";
import { type ScopedGeminiRequest, withScopedRecoveryAdmission } from "./scoped-localization-recovery-provider-gate.js";
import {
  claimRecoveryRun, type RecoveryRunDocument, recoveryReadOptions,
  recoveryRuns, recoveryTransaction, recoveryWriteConcern,
} from "./scoped-localization-recovery-store.js";
import { TranslationProviderError } from "./translation.config.js";

const denied = () => new TranslationProviderError("bad_request", "Provider dispatch refused by the approved recovery scope.");

function providerPolicyMatches(run: RecoveryRunDocument): boolean {
  const config = approvedRecoveryModel();
  return !!config && config.geminiModel === run.pricing.model && config.maxOutputTokens === run.maxOutputTokens &&
    config.timeoutMs === run.providerTimeoutMs;
}

/** Approved work is a durable one-shot claim. A crashed worker is never reclaimed for spending. */
export async function runScopedLocalizationRecovery(
  recoveryId: string,
  identity: LocalizationRecoveryIdentity,
  work: () => Promise<"succeeded" | "skipped" | "failed">,
): Promise<void> {
  const run = await claimRecoveryRun(recoveryId, identity);
  if (!run) return;
  let outcome: "succeeded" | "skipped" | "failed" = "failed";
  let explanation = "Recovery did not publish valid current output.";
  let preDispatchSkip: string | null = null;
  try {
    if (!providerPolicyMatches(run)) {
      outcome = "skipped";
      explanation = "The approved provider configuration is no longer available.";
    } else {
      const observed = await inspectScopedRecovery(run.identity);
      if (observed.state !== "gap" || recoveryBasis(observed) !== run.basis) {
        outcome = "skipped";
        explanation = observed.state === "gap" ? "The current gap or execution plan changed." : observed.reason;
      } else {
        outcome = await withScopedRecoveryAdmission(async (request) => {
          const skip = await reserveRecoveryRequest(run, request);
          if (skip) {
            preDispatchSkip = skip;
            throw denied();
          }
          return { record: (valid, usage) => recordRecoveryResponse(run, valid, usage) };
        }, work);
      }
    }
  } catch {
    // The durable request record below determines whether billing is uncertain.
    // Never pass an error message or provider payload to the administrative view.
  }
  const latest = await recoveryRuns().findOne({ _id: run.id, state: "running" }, recoveryReadOptions);
  if (!latest) return;
  if (!latest.requests && preDispatchSkip) {
    outcome = "skipped";
    explanation = preDispatchSkip;
  }
  if (outcome === "succeeded" && !latest.requests) outcome = "skipped";
  const uncertain = latest.requests > 0 && !latest.responseRecorded;
  await recoveryRuns().updateOne({ _id: run.id, state: "running", requests: latest.requests }, {
    $set: {
      state: uncertain ? "uncertain" : outcome,
      reason: uncertain ? "Provider execution or billing could not be verified. No request was resent."
        : outcome === "succeeded" ? "Validated, current localized output was published."
        : outcome === "skipped" && explanation === "Recovery did not publish valid current output."
          ? "No current work required a provider request."
          : explanation,
      updatedAt: new Date().toISOString(),
    },
  }, { writeConcern: recoveryWriteConcern });
}

/** Called after the real request body is built and immediately before the one HTTP dispatch. */
async function reserveRecoveryRequest(run: RecoveryRunDocument, input: ScopedGeminiRequest): Promise<string | null> {
  let output: unknown;
  try { output = JSON.parse(input.body)?.generationConfig?.maxOutputTokens; } catch { throw denied(); }
  const expectedSource = run.identity.owner === "plp"
    ? `${run.identity.kind}:${run.identity.sourceId}` : run.identity.sourceId;
  if (input.owner !== run.identity.owner || !input.locale ||
      normalizeLanguageRegistryLocaleKey(input.locale) !== normalizeLanguageRegistryLocaleKey(run.identity.locale) ||
      input.sourceRecordId !== expectedSource || input.sourceVersion !== run.identity.version ||
      input.model !== run.pricing.model || input.timeoutMs !== run.providerTimeoutMs || !providerPolicyMatches(run) ||
      Buffer.byteLength(input.body, "utf8") > run.maxRequestBytes ||
      typeof output !== "number" || !Number.isSafeInteger(output) || output <= 0 || output > run.maxOutputTokens) throw denied();

  // Use fresh authoritative output, not the page measurement or the event's
  // version alone. This is separate from the worker's own publication CAS.
  const observed = await inspectScopedRecovery(run.identity);
  if (observed.state !== "gap") return observed.reason;
  if (recoveryBasis(observed) !== run.basis) return "The current gap or execution plan changed.";
  if (observed.terminologyBasis !== recoveryTerminologyBasis(input.terminologyContext ?? undefined)) throw denied();
  return runMongoTransaction(async (session) => {
    if (!providerPolicyMatches(run)) return "The approved provider configuration is no longer available.";
    const now = new Date().toISOString();
    const registry = await getMongoCollection(MONGO_COLLECTIONS.languageRegistry).findOne({
      languageId: run.languageId, locale: run.identity.locale, updatedAt: run.registryRevision,
      enabled: true, contentTranslationEnabled: true,
    }, { session, projection: { _id: 1 }, maxTimeMS: 3000 });
    if (!registry) return "The approved locale configuration changed.";
    const price = await fenceGeminiPricingForRecovery(run.pricingRevision, session);
    if (!price) return "The approved pricing changed or expired.";
    const reserved = await recoveryRuns().updateOne({
      _id: run.id, state: "running", requests: 0, maxRequests: 1,
      dispatchBy: { $gt: new Date().toISOString() },
    }, {
      $inc: { requests: 1 },
      $set: { reason: "Provider request reserved; awaiting the result.", updatedAt: now },
    }, { session });
    if (reserved.matchedCount !== 1) throw denied();
    return null;
  }, recoveryTransaction);
}

function tokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** Only sanitized usage survives. A transport exception never records a successful response. */
async function recordRecoveryResponse(
  run: RecoveryRunDocument, validHttpResponse: boolean, value: unknown,
): Promise<void> {
  const usage = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const inputTokens = tokenCount(usage.promptTokenCount);
  const candidates = tokenCount(usage.candidatesTokenCount);
  const thoughts = usage.thoughtsTokenCount === undefined ? 0 : tokenCount(usage.thoughtsTokenCount);
  const generatedTokens = candidates !== null && thoughts !== null ? tokenCount(candidates + thoughts) : null;
  const observedUsdMicros = inputTokens === null || generatedTokens === null ? null :
    recoveryUsdMicros({ ...run.pricing, inputTokens, generatedTokens });
  try {
    await recoveryRuns().updateOne({ _id: run.id, state: "running", requests: 1 }, {
      $set: { inputTokens, generatedTokens, observedUsdMicros, responseRecorded: validHttpResponse,
        updatedAt: new Date().toISOString() },
    }, { writeConcern: recoveryWriteConcern });
  } catch {
    // The committed debit remains non-replayable. If nothing durable records
    // the response, the run remains uncertain even if publication succeeded.
  }
}
