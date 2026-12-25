import type {
  LocalizationGeminiPricingPolicy, LocalizationRecoveryIdentity, LocalizationRecoveryRun,
} from "@hu/types";
import type { ClientSession, TransactionOptions } from "mongodb";

import { MONGO_COLLECTIONS } from "../../infrastructure/mongodb/mongo-collections.js";
import { getMongoCollection } from "../../infrastructure/mongodb/mongo-database.js";
import { WebUiMessagePackRevisionConflictError } from "../web-ui-message-packs/web-ui-message-pack.errors.js";
import { recoveryIdentityDigest } from "./scoped-localization-recovery-contract.js";

export type RecoveryRunDocument = LocalizationRecoveryRun & {
  _id: string;
  documentType: "run";
  actorUserId: string;
  languageId: string;
  registryRevision: string;
  versionDigest: string;
  basis: string;
  pricing: LocalizationGeminiPricingPolicy;
  pricingRevision: string;
  maxOutputTokens: number;
  maxRequestBytes: number;
  providerTimeoutMs: number;
  dispatchBy: string;
  settleBy: string;
  responseRecorded: boolean;
  completedRequests?: number;
};

type RecoveryFence = { _id: string; documentType: "fence"; runId: string };
const name = MONGO_COLLECTIONS.localizationRecoveryApprovals;
export const recoveryRuns = () => getMongoCollection<RecoveryRunDocument>(name);
const fences = () => getMongoCollection<RecoveryFence>(name);
export const recoveryWriteConcern = { w: "majority", j: true } as const;
export const recoveryTransaction: TransactionOptions = {
  readPreference: "primary",
  readConcern: { level: "snapshot" },
  writeConcern: recoveryWriteConcern,
};
export const recoveryReadOptions = {
  readPreference: "primary",
  readConcern: { level: "majority" },
  maxTimeMS: 3000,
} as const;

const active = (state: LocalizationRecoveryRun["state"]) => state === "queued" || state === "running";

export function projectRecoveryRun(run: RecoveryRunDocument, now: number): LocalizationRecoveryRun {
  const { id, identity, state, reason, requests, maxRequests, inputTokens, generatedTokens, estimatedUsdMicros,
    observedUsdMicros, updatedAt } = run;
  const publicRun = { id, identity, state, reason, requests, maxRequests, inputTokens, generatedTokens,
    estimatedUsdMicros, observedUsdMicros, updatedAt };
  if (!active(state) || now < Date.parse(requests ? run.settleBy : run.dispatchBy)) return publicRun;
  return requests ? {
    ...publicRun, state: "uncertain", reason: "The worker did not report a final result. Do not resend without investigating.",
  } : {
    ...publicRun, state: "skipped", reason: "Approval expired before any provider request.",
  };
}

/** Serialize concurrent approvals, including approvals submitted by different administrators. */
export async function insertRecoveryRun(run: RecoveryRunDocument, session: ClientSession, now: number) {
  const scope = `scope:${recoveryIdentityDigest(run.identity, false)}`;
  const uncertain = await recoveryRuns().findOne({
    documentType: "run", versionDigest: run.versionDigest, state: "uncertain",
  }, { session, projection: { _id: 1 }, maxTimeMS: 3000 });
  if (uncertain) {
    throw new WebUiMessagePackRevisionConflictError(
      "A request for this exact source version has an uncertain outcome. Investigate it before any further recovery.",
    );
  }
  const fence = await fences().findOne({ _id: scope }, { session });
  if (fence) {
    const previous = await recoveryRuns().findOne({ _id: fence.runId }, { session });
    if (!previous) throw new WebUiMessagePackRevisionConflictError("Recovery ownership is unverified.");
    const projected = projectRecoveryRun(previous, now);
    if (active(projected.state) ||
        (projected.state === "uncertain" &&
          previous.versionDigest === run.versionDigest)) {
      throw new WebUiMessagePackRevisionConflictError(
        "Recovery is active, or a request for this version has an uncertain outcome. Check the existing run.",
      );
    }
    if (active(previous.state)) {
      const retired = await recoveryRuns().updateOne(
        { _id: previous._id, state: previous.state, requests: previous.requests },
        { $set: { state: projected.state, reason: projected.reason, updatedAt: new Date(now).toISOString() } }, { session },
      );
      if (retired.matchedCount !== 1) throw new WebUiMessagePackRevisionConflictError("Recovery state changed.");
    }
    const advanced = await fences().updateOne({ _id: scope, runId: fence.runId },
      { $set: { runId: run.id } }, { session });
    if (advanced.matchedCount !== 1) throw new WebUiMessagePackRevisionConflictError("Recovery ownership changed.");
  } else {
    await fences().insertOne({ _id: scope, documentType: "fence", runId: run.id }, { session });
  }
  await recoveryRuns().insertOne(run, { session });
}

export async function claimRecoveryRun(id: string, identity: LocalizationRecoveryIdentity) {
  const now = new Date().toISOString();
  return recoveryRuns().findOneAndUpdate({
    _id: id, documentType: "run", state: "queued", dispatchBy: { $gt: now },
    "identity.owner": identity.owner, "identity.locale": identity.locale,
    "identity.kind": identity.kind, "identity.sourceId": identity.sourceId,
    "identity.version": identity.version,
    "identity.schemaVersion": identity.schemaVersion ?? { $exists: false },
  }, {
    $set: { state: "running", reason: "Checking approved work before dispatch.", updatedAt: now },
  }, { returnDocument: "after", writeConcern: recoveryWriteConcern });
}
