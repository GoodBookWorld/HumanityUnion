import type { LocalizationRecoveryPlan, LocalizationRecoveryPlanItem } from "@hu/types";
import { MongoServerError, type ClientSession } from "mongodb";

import { MONGO_COLLECTIONS } from "../../infrastructure/mongodb/mongo-collections.js";
import { getMongoCollection } from "../../infrastructure/mongodb/mongo-database.js";
import { WebUiMessagePackRevisionConflictError } from "../web-ui-message-packs/web-ui-message-pack.errors.js";
import { recoveryReadOptions, recoveryWriteConcern } from "./scoped-localization-recovery-store.js";

export type GroupedRecoveryOwnership = {
  readonly planId: string;
  readonly ownerInstanceId: string;
  readonly ownerToken: string;
  readonly fencingGeneration: number;
  readonly leaseExpiresAt: string;
  readonly heartbeatAt: string;
};

export type GroupedRecoveryPlanDocument = LocalizationRecoveryPlan & {
  _id: string;
  documentType: "grouped_plan";
  actorUserId: string;
  participantId: string;
  basisDigest: string;
  stopRequested: boolean;
  ownerInstanceId?: string;
  ownerToken?: string;
  fencingGeneration?: number;
  leaseExpiresAt?: string;
  heartbeatAt?: string;
};

export type GroupedRecoveryFence = {
  _id: "grouped-recovery-execution";
  documentType: "grouped_fence";
  planId: string | null;
  ownerInstanceId?: string | null;
  ownerToken?: string | null;
  fencingGeneration?: number;
  leaseExpiresAt?: string | null;
  heartbeatAt?: string;
  claimedAt?: string;
};

export class GroupedRecoveryOwnershipLostError extends Error {
  constructor(message = "Grouped recovery execution ownership was lost or expired.") {
    super(message);
    this.name = "GroupedRecoveryOwnershipLostError";
  }
}

const collection = () => getMongoCollection<GroupedRecoveryPlanDocument | GroupedRecoveryFence>(
  MONGO_COLLECTIONS.localizationRecoveryApprovals,
);

export const groupedRecoveryPlans = () =>
  getMongoCollection<GroupedRecoveryPlanDocument>(MONGO_COLLECTIONS.localizationRecoveryApprovals);

export const groupedRecoveryFences = () =>
  getMongoCollection<GroupedRecoveryFence>(MONGO_COLLECTIONS.localizationRecoveryApprovals);

export function isGroupedOwnershipLive(
  plan: Pick<GroupedRecoveryPlanDocument, "id" | "state" | "ownerInstanceId" | "ownerToken" | "fencingGeneration" | "leaseExpiresAt">,
  fence: GroupedRecoveryFence | null,
  now: number,
): boolean {
  if (plan.state !== "approved" && plan.state !== "running") return false;
  if (!fence || fence.planId !== plan.id) return false;
  if (!plan.ownerInstanceId || !plan.ownerToken || typeof plan.fencingGeneration !== "number") return false;
  if (fence.ownerInstanceId !== plan.ownerInstanceId ||
      fence.ownerToken !== plan.ownerToken ||
      fence.fencingGeneration !== plan.fencingGeneration) {
    return false;
  }
  const fenceExpiry = fence.leaseExpiresAt ? Date.parse(fence.leaseExpiresAt) : NaN;
  const planExpiry = plan.leaseExpiresAt ? Date.parse(plan.leaseExpiresAt) : NaN;
  return Number.isFinite(fenceExpiry) && Number.isFinite(planExpiry) && fenceExpiry > now && planExpiry > now;
}

export async function insertGroupedRecoveryPlan(plan: GroupedRecoveryPlanDocument): Promise<void> {
  await groupedRecoveryPlans().insertOne(plan, { writeConcern: recoveryWriteConcern });
}

export async function readGroupedRecoveryPlan(
  id: string, session?: ClientSession,
): Promise<GroupedRecoveryPlanDocument | null> {
  return groupedRecoveryPlans().findOne(
    { _id: id, documentType: "grouped_plan" },
    session ? { session } : recoveryReadOptions,
  );
}

export async function readGroupedRecoveryFence(
  session?: ClientSession,
): Promise<GroupedRecoveryFence | null> {
  return groupedRecoveryFences().findOne(
    { _id: "grouped-recovery-execution", documentType: "grouped_fence" },
    session ? { session } : recoveryReadOptions,
  );
}

export async function readCurrentGroupedRecoveryPlan(actorUserId: string): Promise<GroupedRecoveryPlanDocument | null> {
  return groupedRecoveryPlans().find({
    documentType: "grouped_plan", actorUserId,
  }, recoveryReadOptions).sort({ updatedAt: -1 }).limit(1).next();
}

export async function replaceGroupedRecoveryPlan(
  plan: GroupedRecoveryPlanDocument,
  expectedState?: GroupedRecoveryPlanDocument["state"],
  session?: ClientSession,
): Promise<void> {
  const filter = expectedState
    ? { _id: plan.id, documentType: "grouped_plan" as const, state: expectedState }
    : { _id: plan.id, documentType: "grouped_plan" as const };
  const updated = await groupedRecoveryPlans().replaceOne(
    filter, plan, session ? { session } : { writeConcern: recoveryWriteConcern },
  );
  if (updated.matchedCount !== 1) {
    throw new WebUiMessagePackRevisionConflictError("Recovery plan state changed. Reload the current plan.");
  }
}

export async function claimGroupedRecoveryExecution(input: {
  planId: string;
  ownerInstanceId: string;
  ownerToken: string;
  leaseMs: number;
  now: number;
}, session: ClientSession): Promise<GroupedRecoveryOwnership> {
  const nowIso = new Date(input.now).toISOString();
  const leaseExpiresAt = new Date(input.now + input.leaseMs).toISOString();
  const existing = await groupedRecoveryFences().findOne(
    { _id: "grouped-recovery-execution" },
    { session },
  );
  if (existing) {
    if (existing.planId) {
      const other = await groupedRecoveryPlans().findOne(
        { _id: existing.planId, documentType: "grouped_plan" },
        { session },
      );
      if (other && (other.state === "approved" || other.state === "running")) {
        throw new WebUiMessagePackRevisionConflictError("Another grouped recovery plan is already executing.");
      }
    }
    const nextGeneration = (typeof existing.fencingGeneration === "number" ? existing.fencingGeneration : 0) + 1;
    const filter = {
      _id: "grouped-recovery-execution" as const,
      planId: existing.planId,
      ...(existing.ownerToken !== undefined ? { ownerToken: existing.ownerToken } : {}),
      ...(existing.fencingGeneration !== undefined ? { fencingGeneration: existing.fencingGeneration } : {}),
    };
    const advanced = await groupedRecoveryFences().updateOne(
      filter,
      {
        $set: {
          planId: input.planId,
          ownerInstanceId: input.ownerInstanceId,
          ownerToken: input.ownerToken,
          fencingGeneration: nextGeneration,
          leaseExpiresAt,
          heartbeatAt: nowIso,
          claimedAt: nowIso,
        },
      },
      { session },
    );
    if (advanced.matchedCount !== 1) {
      throw new WebUiMessagePackRevisionConflictError("Grouped recovery ownership changed.");
    }
    return {
      planId: input.planId,
      ownerInstanceId: input.ownerInstanceId,
      ownerToken: input.ownerToken,
      fencingGeneration: nextGeneration,
      leaseExpiresAt,
      heartbeatAt: nowIso,
    };
  }
  try {
    await groupedRecoveryFences().insertOne({
      _id: "grouped-recovery-execution",
      documentType: "grouped_fence",
      planId: input.planId,
      ownerInstanceId: input.ownerInstanceId,
      ownerToken: input.ownerToken,
      fencingGeneration: 1,
      leaseExpiresAt,
      heartbeatAt: nowIso,
      claimedAt: nowIso,
    }, { session });
  } catch (error) {
    if (!(error instanceof MongoServerError) || error.code !== 11000) throw error;
    throw new WebUiMessagePackRevisionConflictError("Another grouped recovery plan is already executing.");
  }
  return {
    planId: input.planId,
    ownerInstanceId: input.ownerInstanceId,
    ownerToken: input.ownerToken,
    fencingGeneration: 1,
    leaseExpiresAt,
    heartbeatAt: nowIso,
  };
}

export async function renewGroupedRecoveryOwnership(input: {
  ownership: Pick<GroupedRecoveryOwnership, "planId" | "ownerInstanceId" | "ownerToken" | "fencingGeneration">;
  leaseMs: number;
  now: number;
  requireNotStopRequested?: boolean;
}): Promise<GroupedRecoveryOwnership | null> {
  const nowIso = new Date(input.now).toISOString();
  const leaseExpiresAt = new Date(input.now + input.leaseMs).toISOString();
  const fence = await groupedRecoveryFences().findOneAndUpdate(
    {
      _id: "grouped-recovery-execution",
      documentType: "grouped_fence",
      planId: input.ownership.planId,
      ownerInstanceId: input.ownership.ownerInstanceId,
      ownerToken: input.ownership.ownerToken,
      fencingGeneration: input.ownership.fencingGeneration,
      leaseExpiresAt: { $gt: nowIso },
    },
    {
      $set: {
        heartbeatAt: nowIso,
        leaseExpiresAt,
      },
    },
    { returnDocument: "after", writeConcern: recoveryWriteConcern },
  );
  if (!fence) return null;

  const plan = await groupedRecoveryPlans().findOneAndUpdate(
    {
      _id: input.ownership.planId,
      documentType: "grouped_plan",
      state: { $in: ["approved", "running"] },
      ownerInstanceId: input.ownership.ownerInstanceId,
      ownerToken: input.ownership.ownerToken,
      fencingGeneration: input.ownership.fencingGeneration,
      leaseExpiresAt: { $gt: nowIso },
      ...(input.requireNotStopRequested ? { stopRequested: false } : {}),
    },
    {
      $set: {
        heartbeatAt: nowIso,
        leaseExpiresAt,
      },
    },
    { returnDocument: "after", writeConcern: recoveryWriteConcern },
  );
  if (!plan) return null;

  return {
    planId: input.ownership.planId,
    ownerInstanceId: input.ownership.ownerInstanceId,
    ownerToken: input.ownership.ownerToken,
    fencingGeneration: input.ownership.fencingGeneration,
    leaseExpiresAt,
    heartbeatAt: nowIso,
  };
}

export async function updateOwnedGroupedRecoveryPlan(input: {
  ownership: Pick<GroupedRecoveryOwnership, "planId" | "ownerInstanceId" | "ownerToken" | "fencingGeneration">;
  expectedStates: readonly ("approved" | "running")[];
  requireNotStopRequested?: boolean;
  leaseMs: number;
  now: number;
  set: {
    state?: GroupedRecoveryPlanDocument["state"];
    items?: readonly LocalizationRecoveryPlanItem[];
    consumedRequests?: number;
    observedUsdMicros?: number | null;
    stopRequested?: boolean;
    stopReason?: string;
  };
  unsetStopReason?: boolean;
}): Promise<GroupedRecoveryPlanDocument | null> {
  const nowIso = new Date(input.now).toISOString();
  const nextLease = input.set.state === "completed" || input.set.state === "stopped"
    ? nowIso
    : new Date(input.now + input.leaseMs).toISOString();

  // Verify the fence itself is still held and unexpired before mutating plan state.
  const fence = await groupedRecoveryFences().findOneAndUpdate(
    {
      _id: "grouped-recovery-execution",
      documentType: "grouped_fence",
      planId: input.ownership.planId,
      ownerInstanceId: input.ownership.ownerInstanceId,
      ownerToken: input.ownership.ownerToken,
      fencingGeneration: input.ownership.fencingGeneration,
      leaseExpiresAt: { $gt: nowIso },
    },
    {
      $set: {
        heartbeatAt: nowIso,
        leaseExpiresAt: nextLease,
      },
    },
    { returnDocument: "after", writeConcern: recoveryWriteConcern },
  );
  if (!fence) return null;

  const $set: Record<string, unknown> = {
    heartbeatAt: nowIso,
    leaseExpiresAt: nextLease,
    updatedAt: nowIso,
  };
  if (input.set.state !== undefined) $set.state = input.set.state;
  if (input.set.items !== undefined) $set.items = input.set.items;
  if (input.set.consumedRequests !== undefined) $set.consumedRequests = input.set.consumedRequests;
  if (input.set.observedUsdMicros !== undefined) $set.observedUsdMicros = input.set.observedUsdMicros;
  if (input.set.stopRequested !== undefined) $set.stopRequested = input.set.stopRequested;
  if (input.set.stopReason !== undefined) $set.stopReason = input.set.stopReason;

  const update: Record<string, unknown> = { $set };
  if (input.unsetStopReason) update.$unset = { stopReason: "" };

  return groupedRecoveryPlans().findOneAndUpdate(
    {
      _id: input.ownership.planId,
      documentType: "grouped_plan",
      state: { $in: [...input.expectedStates] },
      ownerInstanceId: input.ownership.ownerInstanceId,
      ownerToken: input.ownership.ownerToken,
      fencingGeneration: input.ownership.fencingGeneration,
      leaseExpiresAt: { $gt: nowIso },
      ...(input.requireNotStopRequested ? { stopRequested: false } : {}),
    },
    update,
    { returnDocument: "after", writeConcern: recoveryWriteConcern },
  );
}

export async function reconcileDispatchedItemAccounting(input: {
  planId: string;
  itemKey: string;
  runId: string;
  state: "succeeded" | "failed" | "skipped" | "uncertain";
  skipReason?: string;
  requests: number;
  observedUsdMicros: number | null;
  reassessedState?: LocalizationRecoveryPlanItem["reassessedState"];
  allowBindUnsetRunId?: boolean;
  now: number;
}): Promise<boolean> {
  const plan = await readGroupedRecoveryPlan(input.planId);
  if (!plan) return false;
  const target = plan.items.find((row) => row.key === input.itemKey);
  if (!target) return false;
  const canUpdateExistingRun = target.runId === input.runId &&
    (target.state === "running" || target.state === "uncertain");
  const canBindLostDispatch = Boolean(input.allowBindUnsetRunId) &&
    !target.runId && (target.state === "stopped" || target.state === "running");
  if (!canUpdateExistingRun && !canBindLostDispatch) return false;

  const nextItems = plan.items.map((item) => item.key === input.itemKey
    ? {
      ...item,
      runId: input.runId,
      state: input.state,
      skipReason: input.state === "succeeded" ? undefined : input.skipReason,
      requests: input.requests,
      observedUsdMicros: input.observedUsdMicros,
      ...(input.reassessedState ? { reassessedState: input.reassessedState } : {}),
    }
    : item);
  const consumedRequests = nextItems.reduce((sum, item) => sum + item.requests, 0);
  const observed = nextItems.filter((item) => item.requests > 0);
  const observedUsdMicros = observed.some((item) => item.observedUsdMicros == null)
    ? null
    : observed.reduce((sum, item) => sum + (item.observedUsdMicros ?? 0), 0);

  // Never alter plan.state or any other item's state; only reconcile this dispatched run's accounting.
  const updated = await groupedRecoveryPlans().updateOne(
    {
      _id: input.planId,
      documentType: "grouped_plan",
      updatedAt: plan.updatedAt,
    },
    {
      $set: {
        items: nextItems,
        consumedRequests,
        observedUsdMicros,
        updatedAt: new Date(input.now).toISOString(),
      },
    },
    { writeConcern: recoveryWriteConcern },
  );
  return updated.matchedCount === 1;
}

export async function markGroupedRecoveryStopRequested(planId: string, reason: string): Promise<void> {
  const updated = await groupedRecoveryPlans().updateOne(
    { _id: planId, documentType: "grouped_plan", state: { $in: ["approved", "running"] } },
    {
      $set: {
        stopRequested: true,
        stopReason: reason,
        updatedAt: new Date().toISOString(),
      },
    },
    { writeConcern: recoveryWriteConcern },
  );
  if (updated.matchedCount !== 1) {
    throw new WebUiMessagePackRevisionConflictError("Recovery plan state changed. Reload the current plan.");
  }
}

export async function releaseGroupedRecoveryExecution(
  ownership: Pick<GroupedRecoveryOwnership, "planId" | "ownerInstanceId" | "ownerToken" | "fencingGeneration">,
  session?: ClientSession,
): Promise<boolean> {
  const result = await groupedRecoveryFences().updateOne(
    {
      _id: "grouped-recovery-execution",
      documentType: "grouped_fence",
      planId: ownership.planId,
      ownerInstanceId: ownership.ownerInstanceId,
      ownerToken: ownership.ownerToken,
      fencingGeneration: ownership.fencingGeneration,
    },
    {
      $set: {
        planId: null,
        ownerInstanceId: null,
        ownerToken: null,
        leaseExpiresAt: null,
        heartbeatAt: new Date().toISOString(),
      },
    },
    session ? { session } : { writeConcern: recoveryWriteConcern },
  );
  return result.modifiedCount === 1;
}

export async function releaseExpiredGroupedRecoveryFence(
  fence: Pick<GroupedRecoveryFence, "planId" | "ownerInstanceId" | "ownerToken" | "fencingGeneration">,
  session: ClientSession,
): Promise<boolean> {
  if (!fence.planId) return false;
  const filter: Record<string, unknown> = {
    _id: "grouped-recovery-execution",
    documentType: "grouped_fence",
    planId: fence.planId,
  };
  if (fence.ownerInstanceId !== undefined) filter.ownerInstanceId = fence.ownerInstanceId;
  if (fence.ownerToken !== undefined) filter.ownerToken = fence.ownerToken;
  if (fence.fencingGeneration !== undefined) filter.fencingGeneration = fence.fencingGeneration;
  const result = await groupedRecoveryFences().updateOne(
    filter,
    {
      $set: {
        planId: null,
        ownerInstanceId: null,
        ownerToken: null,
        leaseExpiresAt: null,
        heartbeatAt: new Date().toISOString(),
      },
    },
    { session },
  );
  return result.modifiedCount === 1;
}

export async function listInterruptedGroupedRecoveryPlans(): Promise<readonly GroupedRecoveryPlanDocument[]> {
  return groupedRecoveryPlans().find({
    documentType: "grouped_plan", state: { $in: ["approved", "running"] },
  }, recoveryReadOptions).toArray();
}

export { collection as groupedRecoveryCollection };
