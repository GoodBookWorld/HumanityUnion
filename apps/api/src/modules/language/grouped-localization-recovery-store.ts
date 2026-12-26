import type { LocalizationRecoveryPlan } from "@hu/types";
import { MongoServerError, type ClientSession } from "mongodb";

import { MONGO_COLLECTIONS } from "../../infrastructure/mongodb/mongo-collections.js";
import { getMongoCollection } from "../../infrastructure/mongodb/mongo-database.js";
import { WebUiMessagePackRevisionConflictError } from "../web-ui-message-packs/web-ui-message-pack.errors.js";
import { recoveryReadOptions, recoveryWriteConcern } from "./scoped-localization-recovery-store.js";

export type GroupedRecoveryPlanDocument = LocalizationRecoveryPlan & {
  _id: string;
  documentType: "grouped_plan";
  actorUserId: string;
  participantId: string;
  basisDigest: string;
  stopRequested: boolean;
};

type GroupedRecoveryFence = {
  _id: "grouped-recovery-execution";
  documentType: "grouped_fence";
  planId: string;
};

const collection = () => getMongoCollection<GroupedRecoveryPlanDocument | GroupedRecoveryFence>(
  MONGO_COLLECTIONS.localizationRecoveryApprovals,
);

export const groupedRecoveryPlans = () =>
  getMongoCollection<GroupedRecoveryPlanDocument>(MONGO_COLLECTIONS.localizationRecoveryApprovals);

const fences = () => getMongoCollection<GroupedRecoveryFence>(MONGO_COLLECTIONS.localizationRecoveryApprovals);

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

export async function claimGroupedRecoveryExecution(planId: string, session: ClientSession): Promise<void> {
  const existing = await fences().findOne({ _id: "grouped-recovery-execution" }, { session });
  if (existing && existing.planId !== planId) {
    const other = await groupedRecoveryPlans().findOne({ _id: existing.planId, documentType: "grouped_plan" }, { session });
    if (other && (other.state === "approved" || other.state === "running")) {
      throw new WebUiMessagePackRevisionConflictError("Another grouped recovery plan is already executing.");
    }
    const advanced = await fences().updateOne(
      { _id: "grouped-recovery-execution", planId: existing.planId },
      { $set: { planId } },
      { session },
    );
    if (advanced.matchedCount !== 1) {
      throw new WebUiMessagePackRevisionConflictError("Grouped recovery ownership changed.");
    }
    return;
  }
  if (!existing) {
    try {
      await fences().insertOne({
        _id: "grouped-recovery-execution", documentType: "grouped_fence", planId,
      }, { session });
    } catch (error) {
      if (!(error instanceof MongoServerError) || error.code !== 11000) throw error;
      throw new WebUiMessagePackRevisionConflictError("Another grouped recovery plan is already executing.");
    }
  }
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

export async function releaseGroupedRecoveryExecution(planId: string): Promise<void> {
  await fences().deleteOne({ _id: "grouped-recovery-execution", planId }, { writeConcern: recoveryWriteConcern });
}

export async function listInterruptedGroupedRecoveryPlans(): Promise<readonly GroupedRecoveryPlanDocument[]> {
  return groupedRecoveryPlans().find({
    documentType: "grouped_plan", state: { $in: ["approved", "running"] },
  }, recoveryReadOptions).toArray();
}

export { collection as groupedRecoveryCollection };
