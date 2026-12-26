import type {
  LocalizationRecoveryIdentity,
  LocalizationRecoveryPlan,
  LocalizationRecoveryPlanItem,
} from "@hu/types";
import { MongoServerError, type ClientSession } from "mongodb";

import { MONGO_COLLECTIONS } from "../../infrastructure/mongodb/mongo-collections.js";
import { getMongoCollection } from "../../infrastructure/mongodb/mongo-database.js";
import { WebUiMessagePackRevisionConflictError } from "../web-ui-message-packs/web-ui-message-pack.errors.js";
import { groupedRecoveryItemKey } from "./grouped-localization-recovery-contract.js";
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

export type GroupedRecoveryItemAuthorization = {
  readonly ownership: Pick<
    GroupedRecoveryOwnership,
    "planId" | "ownerInstanceId" | "ownerToken" | "fencingGeneration"
  >;
  readonly itemKey: string;
  readonly leaseMs: number;
};

export class GroupedRecoveryOwnershipLostError extends Error {
  constructor(message = "Grouped recovery execution ownership was lost or expired.") {
    super(message);
    this.name = "GroupedRecoveryOwnershipLostError";
  }
}

export class GroupedRecoveryAuthorizationStoppedError extends Error {
  constructor(message = "Grouped recovery was stopped before dispatch.") {
    super(message);
    this.name = "GroupedRecoveryAuthorizationStoppedError";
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

export async function authorizeGroupedItemDispatchInTransaction(input: {
  authorization: GroupedRecoveryItemAuthorization;
  runId: string;
  identity: LocalizationRecoveryIdentity;
  maxRequests: number;
  estimatedUsdMicros: number;
  now: number;
}, session: ClientSession): Promise<GroupedRecoveryPlanDocument> {
  const { ownership, itemKey, leaseMs } = input.authorization;
  const nowIso = new Date(input.now).toISOString();
  const nextLeaseIso = new Date(input.now + leaseMs).toISOString();

  // Conditional write on the execution fence establishes transactional write-lock /
  // WriteConflict protection against concurrent halt, release, or ownership transfer.
  const fence = await groupedRecoveryFences().findOneAndUpdate(
    {
      _id: "grouped-recovery-execution",
      documentType: "grouped_fence",
      planId: ownership.planId,
      ownerInstanceId: ownership.ownerInstanceId,
      ownerToken: ownership.ownerToken,
      fencingGeneration: ownership.fencingGeneration,
      leaseExpiresAt: { $gt: nowIso },
    },
    {
      $set: {
        heartbeatAt: nowIso,
        leaseExpiresAt: nextLeaseIso,
      },
    },
    { session, returnDocument: "after" },
  );
  if (!fence) {
    throw new GroupedRecoveryOwnershipLostError(
      "Grouped recovery execution fence is expired, released, or owned by another instance.",
    );
  }

  const plan = await readGroupedRecoveryPlan(ownership.planId, session);
  if (!plan || plan.state !== "running" ||
      plan.ownerInstanceId !== ownership.ownerInstanceId ||
      plan.ownerToken !== ownership.ownerToken ||
      plan.fencingGeneration !== ownership.fencingGeneration ||
      !plan.leaseExpiresAt || Date.parse(plan.leaseExpiresAt) <= input.now) {
    throw new GroupedRecoveryOwnershipLostError(
      "Grouped recovery plan is no longer owned or running.",
    );
  }
  if (plan.stopRequested) {
    throw new GroupedRecoveryAuthorizationStoppedError(
      plan.stopReason ?? "Administrator stopped remaining recovery work.",
    );
  }

  const item = plan.items.find((row) => row.key === itemKey);
  if (!item || item.state !== "pending" || item.runId ||
      groupedRecoveryItemKey(input.identity) !== item.key) {
    throw new WebUiMessagePackRevisionConflictError(
      "The approved grouped recovery item is no longer pending.",
    );
  }
  if (plan.items.some((row) => row.state === "running")) {
    throw new WebUiMessagePackRevisionConflictError(
      "Another item in this grouped recovery plan is already running.",
    );
  }
  if (input.maxRequests > item.maxRequests || input.estimatedUsdMicros > item.estimatedUsdMicros) {
    throw new WebUiMessagePackRevisionConflictError(
      "Fresh authorization would exceed the approved item recovery consent.",
    );
  }
  const consumedRequests = plan.items.reduce((sum, row) => sum + row.requests, 0);
  if (consumedRequests + input.maxRequests > plan.maxRequests) {
    throw new WebUiMessagePackRevisionConflictError(
      "The approved request allowance is exhausted.",
    );
  }
  const modeledUsed = plan.items
    .filter((row) => row.runId || row.state === "running" || row.state === "succeeded" ||
      row.state === "failed" || row.state === "uncertain")
    .reduce((sum, row) => sum + row.estimatedUsdMicros, 0);
  if (modeledUsed + input.estimatedUsdMicros > plan.estimatedUsdMicros) {
    throw new WebUiMessagePackRevisionConflictError(
      "The approved modeled cost allowance is exhausted.",
    );
  }

  const nextItems = plan.items.map((row) => row.key === itemKey
    ? { ...row, state: "running" as const, runId: input.runId }
    : row);

  // Conditional write on the grouped plan document establishes transactional write-lock /
  // WriteConflict protection against concurrent stopRequested or startup halt and binds runId atomically.
  const updated = await groupedRecoveryPlans().findOneAndUpdate(
    {
      _id: ownership.planId,
      documentType: "grouped_plan",
      state: "running",
      stopRequested: false,
      ownerInstanceId: ownership.ownerInstanceId,
      ownerToken: ownership.ownerToken,
      fencingGeneration: ownership.fencingGeneration,
      leaseExpiresAt: { $gt: nowIso },
      updatedAt: plan.updatedAt,
      items: { $elemMatch: { key: itemKey, state: "pending", runId: { $exists: false } } },
    },
    {
      $set: {
        items: nextItems,
        heartbeatAt: nowIso,
        leaseExpiresAt: nextLeaseIso,
        updatedAt: nowIso,
      },
    },
    { session, returnDocument: "after" },
  );
  if (!updated) {
    throw new GroupedRecoveryOwnershipLostError(
      "Grouped recovery plan state, stop status, or ownership changed during authorization.",
    );
  }
  return updated;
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
  now: number;
}): Promise<boolean> {
  const plan = await readGroupedRecoveryPlan(input.planId);
  if (!plan) return false;
  const target = plan.items.find((row) => row.key === input.itemKey);
  if (!target || target.runId !== input.runId) return false;
  if (target.state !== "running" && target.state !== "uncertain") return false;

  const nextItems = plan.items.map((item) => item.key === input.itemKey
    ? {
      ...item,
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
      items: { $elemMatch: { key: input.itemKey, runId: input.runId, state: { $in: ["running", "uncertain"] } } },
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
