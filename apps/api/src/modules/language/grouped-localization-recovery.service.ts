import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import type {
  LocalizationRecoveryPlan,
  LocalizationRecoveryPlanItem,
  LocalizationRecoveryRun,
} from "@hu/types";

import { runMongoTransaction } from "../../infrastructure/mongodb/mongo-transaction.js";
import { AdministrationValidationError } from "../administration/administration.errors.js";
import { record as recordAudit } from "../administration/audit.service.js";
import { WebUiMessagePackRevisionConflictError } from "../web-ui-message-packs/web-ui-message-pack.errors.js";
import { readWebUiGeminiPricingSettings } from "../web-ui-message-packs/web-ui-gemini-pricing.js";
import { loadAdminPersistedLanguageForDiagnostics } from "./language-registry/language-registry.service.js";
import {
  GROUPED_RECOVERY_HEARTBEAT_MS,
  GROUPED_RECOVERY_ITEM_WAIT_MS,
  GROUPED_RECOVERY_LEASE_MS,
  GROUPED_RECOVERY_PLAN_TTL_MS,
  GROUPED_RECOVERY_POLL_MS,
  groupedRecoveryPlanDigest,
} from "./grouped-localization-recovery-contract.js";
import { discoverGroupedLocalizationRecovery } from "./grouped-localization-recovery-planner.js";
import {
  claimGroupedRecoveryExecution,
  GroupedRecoveryAuthorizationStoppedError,
  GroupedRecoveryOwnershipLostError,
  groupedRecoveryPlans,
  insertGroupedRecoveryPlan,
  isGroupedOwnershipLive,
  listInterruptedGroupedRecoveryPlans,
  markGroupedRecoveryStopRequested,
  readCurrentGroupedRecoveryPlan,
  readGroupedRecoveryFence,
  readGroupedRecoveryPlan,
  reconcileDispatchedItemAccounting,
  releaseExpiredGroupedRecoveryFence,
  releaseGroupedRecoveryExecution,
  renewGroupedRecoveryOwnership,
  replaceGroupedRecoveryPlan,
  updateOwnedGroupedRecoveryPlan,
  type GroupedRecoveryOwnership,
  type GroupedRecoveryPlanDocument,
} from "./grouped-localization-recovery-store.js";
import { approvedRecoveryModel, inspectScopedRecovery } from "./scoped-localization-recovery-evidence.js";
import { isScopedLocalizationRecoveryEnabled, recoveryBasis } from "./scoped-localization-recovery-contract.js";
import {
  readLocalizationProviderPacing,
  waitForLocalizationProviderPacingWindow,
} from "./localization-provider-governor.js";
import {
  approveScopedLocalizationRecovery,
  previewScopedLocalizationRecovery,
  qualifyScopedLocalizationRecovery,
} from "./scoped-localization-recovery.service.js";
import {
  projectRecoveryRun, recoveryReadOptions, recoveryRuns, recoveryTransaction,
} from "./scoped-localization-recovery-store.js";

const idPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export type GroupedRecoveryExecutionRuntime = {
  readonly instanceId: string;
  readonly running: Set<string>;
};

export function createGroupedRecoveryExecutionRuntime(instanceId?: string): GroupedRecoveryExecutionRuntime {
  return {
    instanceId: instanceId ?? `${hostname()}:${process.pid}:${randomUUID()}`,
    running: new Set<string>(),
  };
}

const defaultRuntime = createGroupedRecoveryExecutionRuntime();

let dispatchPump: (() => Promise<void>) | null = null;
let beforeDispatchHook: ((input: {
  planId: string;
  item: LocalizationRecoveryPlanItem;
  ownership: GroupedRecoveryOwnership;
  runtime: GroupedRecoveryExecutionRuntime;
}) => Promise<void>) | null = null;
let waitMs = GROUPED_RECOVERY_ITEM_WAIT_MS;
let pollMs = GROUPED_RECOVERY_POLL_MS;
let leaseMs = GROUPED_RECOVERY_LEASE_MS;
let heartbeatMs = GROUPED_RECOVERY_HEARTBEAT_MS;

export function setGroupedRecoveryDispatchPumpForTests(pump: (() => Promise<void>) | null): void {
  dispatchPump = pump;
}

export function setGroupedRecoveryBeforeDispatchHookForTests(
  hook: ((input: {
    planId: string;
    item: LocalizationRecoveryPlanItem;
    ownership: GroupedRecoveryOwnership;
    runtime: GroupedRecoveryExecutionRuntime;
  }) => Promise<void>) | null,
): void {
  beforeDispatchHook = hook;
}

export function setGroupedRecoveryTimingForTests(input: {
  waitMs?: number;
  pollMs?: number;
  leaseMs?: number;
  heartbeatMs?: number;
} | null): void {
  waitMs = input?.waitMs ?? GROUPED_RECOVERY_ITEM_WAIT_MS;
  pollMs = input?.pollMs ?? GROUPED_RECOVERY_POLL_MS;
  leaseMs = input?.leaseMs ?? GROUPED_RECOVERY_LEASE_MS;
  heartbeatMs = input?.heartbeatMs ?? GROUPED_RECOVERY_HEARTBEAT_MS;
}

function publicPlan(plan: GroupedRecoveryPlanDocument): LocalizationRecoveryPlan {
  const { id, state, discovery, languageIds, locales, items, exclusions, ctCount, plpCount, maxRequests,
    estimatedUsdMicros, consumedRequests, observedUsdMicros, pricingRevision, model, expiresAt, createdAt,
    updatedAt, stopReason, approvedAt } = plan;
  return {
    id, state, discovery, languageIds, locales, items, exclusions, ctCount, plpCount, maxRequests,
    estimatedUsdMicros, consumedRequests, observedUsdMicros, pricingRevision, model, expiresAt, createdAt,
    updatedAt, ...(stopReason ? { stopReason } : {}), ...(approvedAt ? { approvedAt } : {}),
  };
}

function recount(items: readonly LocalizationRecoveryPlanItem[]) {
  const consumedRequests = items.reduce((sum, item) => sum + item.requests, 0);
  const observed = items.filter((item) => item.requests > 0);
  const observedUsdMicros = observed.some((item) => item.observedUsdMicros == null)
    ? null
    : observed.reduce((sum, item) => sum + (item.observedUsdMicros ?? 0), 0);
  return { consumedRequests, observedUsdMicros };
}

function modeledCostUsed(items: readonly LocalizationRecoveryPlanItem[]): number {
  return items
    .filter((item) => item.runId || item.state === "running" || item.state === "succeeded" ||
      item.state === "failed" || item.state === "uncertain")
    .reduce((sum, item) => sum + item.estimatedUsdMicros, 0);
}

async function loadOwnedPlan(actorUserId: string, planId: string) {
  if (!idPattern.test(planId)) throw new AdministrationValidationError("Select one current recovery plan.");
  await listOwned(actorUserId);
  const plan = await readGroupedRecoveryPlan(planId);
  if (!plan || plan.actorUserId !== actorUserId) {
    throw new AdministrationValidationError("Recovery plan not found.");
  }
  return plan;
}

async function listOwned(actorUserId: string) {
  await loadAdminPersistedLanguageForDiagnostics(actorUserId, (await discoverActorLanguage(actorUserId)));
}

async function discoverActorLanguage(actorUserId: string) {
  const { listAdminPersistedLanguagesForDiagnostics } = await import("./language-registry/language-registry.service.js");
  const languages = await listAdminPersistedLanguagesForDiagnostics(actorUserId);
  const first = languages[0];
  if (!first) throw new AdministrationValidationError("No languages are available.");
  return first.languageId;
}

export async function buildGroupedLocalizationRecoveryPlan(input: {
  actorUserId: string; languageIds?: unknown;
}): Promise<LocalizationRecoveryPlan> {
  const discovered = await discoverGroupedLocalizationRecovery(input);
  if (discovered.discovery !== "complete") {
    throw new AdministrationValidationError(
      `Recovery discovery is incomplete. Partial inventory cannot be approved as a complete plan.${
        discovered.incompleteReasons.length ? ` ${discovered.incompleteReasons.join(", ")}` : ""
      }`,
    );
  }
  const languageId = discovered.languages[0]!.languageId;
  const { participantId } = await loadAdminPersistedLanguageForDiagnostics(input.actorUserId, languageId);
  const now = Date.now();
  const items = discovered.items;
  const maxRequests = items.reduce((sum, item) => sum + item.maxRequests, 0);
  const estimatedUsdMicros = items.reduce((sum, item) => sum + item.estimatedUsdMicros, 0);
  const languageIds = discovered.languages.map((row) => row.languageId);
  const planId = randomUUID();
  const plan: GroupedRecoveryPlanDocument = {
    _id: planId,
    id: planId,
    documentType: "grouped_plan",
    actorUserId: input.actorUserId,
    participantId,
    basisDigest: groupedRecoveryPlanDigest({
      languageIds, pricingRevision: discovered.pricingRevision, maxRequests, estimatedUsdMicros, items,
    }),
    stopRequested: false,
    state: "offered",
    discovery: "complete",
    languageIds,
    locales: discovered.languages.map((row) => row.locale),
    items,
    exclusions: discovered.exclusions,
    ctCount: items.filter((item) => item.identity.owner === "ct").length,
    plpCount: items.filter((item) => item.identity.owner === "plp").length,
    maxRequests,
    estimatedUsdMicros,
    consumedRequests: 0,
    observedUsdMicros: 0,
    pricingRevision: discovered.pricingRevision,
    model: discovered.model,
    expiresAt: new Date(now + GROUPED_RECOVERY_PLAN_TTL_MS).toISOString(),
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
  };
  await insertGroupedRecoveryPlan(plan);
  return publicPlan(plan);
}

export async function readGroupedLocalizationRecoveryPlan(input: {
  actorUserId: string; planId: string;
}): Promise<LocalizationRecoveryPlan> {
  const plan = await expireOfferedPlan(await loadOwnedPlan(input.actorUserId, input.planId));
  return publicPlan(plan);
}

async function expireOfferedPlan(plan: GroupedRecoveryPlanDocument): Promise<GroupedRecoveryPlanDocument> {
  if (plan.state === "offered" && Date.parse(plan.expiresAt) <= Date.now()) {
    const expired: GroupedRecoveryPlanDocument = {
      ...plan,
      state: "expired",
      stopReason: "Plan confirmation expired.",
      updatedAt: new Date().toISOString(),
    };
    try {
      await replaceGroupedRecoveryPlan(expired, "offered");
      return expired;
    } catch {
      return (await readGroupedRecoveryPlan(plan.id)) ?? plan;
    }
  }
  return plan;
}

export async function readCurrentGroupedLocalizationRecoveryPlan(input: {
  actorUserId: string;
}): Promise<LocalizationRecoveryPlan | null> {
  await discoverActorLanguage(input.actorUserId);
  const plan = await readCurrentGroupedRecoveryPlan(input.actorUserId);
  return plan ? publicPlan(await expireOfferedPlan(plan)) : null;
}

export async function approveGroupedLocalizationRecoveryPlan(input: {
  actorUserId: string;
  planId: string;
  runtime?: GroupedRecoveryExecutionRuntime;
}): Promise<LocalizationRecoveryPlan> {
  const runtime = input.runtime ?? defaultRuntime;
  const plan = await loadOwnedPlan(input.actorUserId, input.planId);
  // Idempotent replay: never kick a duplicate execution loop or resume expired/interrupted work.
  if (plan.state === "approved" || plan.state === "running" ||
      plan.state === "completed" || plan.state === "stopped" || plan.state === "expired") {
    return publicPlan(plan);
  }
  if (plan.state !== "offered" || Date.parse(plan.expiresAt) <= Date.now()) {
    throw new WebUiMessagePackRevisionConflictError("Recovery plan confirmation expired. Build a fresh plan.");
  }
  if (plan.discovery !== "complete") {
    throw new AdministrationValidationError("Partial inventory cannot be approved.");
  }
  const pricing = await readWebUiGeminiPricingSettings();
  if (pricing.status !== "current" || pricing.revision !== plan.pricingRevision || !approvedRecoveryModel()) {
    throw new WebUiMessagePackRevisionConflictError("Recovery pricing or configuration changed. Build a fresh plan.");
  }
  const digest = groupedRecoveryPlanDigest({
    languageIds: plan.languageIds, pricingRevision: plan.pricingRevision,
    maxRequests: plan.maxRequests, estimatedUsdMicros: plan.estimatedUsdMicros, items: plan.items,
  });
  if (digest !== plan.basisDigest) {
    throw new WebUiMessagePackRevisionConflictError("Recovery plan evidence changed. Build a fresh plan.");
  }

  // Safely halt any previously abandoned (expired-lease) plan before claiming the execution fence.
  // Live plans held by active instances are untouched and will block overlapping approval.
  await haltInterruptedGroupedRecoveryPlans();

  const { approved, ownership } = await runMongoTransaction(async (session) => {
    const current = await readGroupedRecoveryPlan(plan.id, session);
    if (!current) throw new WebUiMessagePackRevisionConflictError("Recovery plan not found.");
    if (current.state !== "offered") {
      return { approved: current, ownership: null };
    }
    const now = Date.now();
    if (Date.parse(current.expiresAt) <= now) {
      throw new WebUiMessagePackRevisionConflictError("Recovery plan confirmation expired. Build a fresh plan.");
    }
    const claimed = await claimGroupedRecoveryExecution({
      planId: current.id,
      ownerInstanceId: runtime.instanceId,
      ownerToken: randomUUID(),
      leaseMs,
      now,
    }, session);
    const nowIso = new Date(now).toISOString();
    const next: GroupedRecoveryPlanDocument = {
      ...current,
      state: "approved",
      approvedAt: nowIso,
      updatedAt: nowIso,
      ownerInstanceId: claimed.ownerInstanceId,
      ownerToken: claimed.ownerToken,
      fencingGeneration: claimed.fencingGeneration,
      leaseExpiresAt: claimed.leaseExpiresAt,
      heartbeatAt: claimed.heartbeatAt,
    };
    await replaceGroupedRecoveryPlan(next, "offered", session);
    await recordAudit({
      actorParticipantId: current.participantId, action: "localization.grouped_recovery.approve",
      targetType: "localization_recovery_plan", targetId: current.id,
      afterSummary: `items=${current.items.length}; maxRequests=${current.maxRequests}; estimatedUsdMicros=${current.estimatedUsdMicros}; pricingRevision=${current.pricingRevision}; fencingGeneration=${claimed.fencingGeneration}`,
    }, session);
    return { approved: next, ownership: claimed };
  }, recoveryTransaction);

  if (ownership) {
    kickGroupedRecoveryPlan(approved.id, ownership, runtime);
  }
  return publicPlan(approved);
}

export async function stopGroupedLocalizationRecoveryPlan(input: {
  actorUserId: string; planId: string;
}): Promise<LocalizationRecoveryPlan> {
  const plan = await loadOwnedPlan(input.actorUserId, input.planId);
  if (plan.state !== "approved" && plan.state !== "running") return publicPlan(plan);
  await markGroupedRecoveryStopRequested(
    plan.id, plan.stopReason ?? "Administrator stopped remaining recovery work.",
  );
  return publicPlan((await readGroupedRecoveryPlan(plan.id)) ?? plan);
}

function kickGroupedRecoveryPlan(
  planId: string,
  ownership: GroupedRecoveryOwnership,
  runtime: GroupedRecoveryExecutionRuntime,
) {
  if (runtime.running.has(planId)) return;
  runtime.running.add(planId);
  void executeGroupedRecoveryPlan(planId, ownership, runtime).catch(async () => {
    const plan = await readGroupedRecoveryPlan(planId);
    if (plan && (plan.state === "approved" || plan.state === "running") &&
        plan.ownerToken === ownership.ownerToken &&
        plan.fencingGeneration === ownership.fencingGeneration) {
      await stopRemainingOwned(
        plan, ownership, "Grouped recovery stopped after an unexpected execution error.",
      ).catch(() => undefined);
    }
  }).finally(() => runtime.running.delete(planId));
}

async function readRun(runId: string): Promise<LocalizationRecoveryRun | null> {
  const run = await recoveryRuns().findOne({ _id: runId, documentType: "run" }, recoveryReadOptions);
  return run ? projectRecoveryRun(run, Date.now()) : null;
}

async function waitForRun(runId: string): Promise<LocalizationRecoveryRun | null> {
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    if (dispatchPump) {
      try { await dispatchPump(); } catch { /* The durable run ledger remains authoritative. */ }
    }
    const run = await readRun(runId);
    if (run && run.state !== "queued" && run.state !== "running") return run;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return readRun(runId);
}

function updateItem(
  items: readonly LocalizationRecoveryPlanItem[],
  key: string,
  patch: Partial<LocalizationRecoveryPlanItem>,
): LocalizationRecoveryPlanItem[] {
  return items.map((item) => item.key === key ? { ...item, ...patch } : item);
}

async function persistOwnedProgress(input: {
  ownership: GroupedRecoveryOwnership;
  expectedStates: readonly ("approved" | "running")[];
  nextState?: GroupedRecoveryPlanDocument["state"];
  items: readonly LocalizationRecoveryPlanItem[];
  stopRequested?: boolean;
  stopReason?: string;
  unsetStopReason?: boolean;
  requireNotStopRequested?: boolean;
}): Promise<GroupedRecoveryPlanDocument | null> {
  const counts = recount(input.items);
  return updateOwnedGroupedRecoveryPlan({
    ownership: input.ownership,
    expectedStates: input.expectedStates,
    requireNotStopRequested: input.requireNotStopRequested,
    leaseMs,
    now: Date.now(),
    set: {
      ...(input.nextState !== undefined ? { state: input.nextState } : {}),
      items: input.items,
      consumedRequests: counts.consumedRequests,
      observedUsdMicros: counts.observedUsdMicros,
      ...(input.stopRequested !== undefined ? { stopRequested: input.stopRequested } : {}),
      ...(input.stopReason !== undefined ? { stopReason: input.stopReason } : {}),
    },
    unsetStopReason: input.unsetStopReason,
  });
}

async function stopRemainingOwned(
  plan: GroupedRecoveryPlanDocument,
  ownership: GroupedRecoveryOwnership,
  reason: string,
): Promise<GroupedRecoveryPlanDocument | null> {
  const items = plan.items.map((item) => item.state === "pending"
    ? { ...item, state: "stopped" as const, skipReason: reason }
    : item);
  const stopped = await persistOwnedProgress({
    ownership,
    expectedStates: ["approved", "running"],
    nextState: "stopped",
    items,
    stopRequested: true,
    stopReason: reason,
  });
  if (stopped) {
    await releaseGroupedRecoveryExecution(ownership);
  }
  return stopped;
}

export async function executeGroupedRecoveryPlan(
  planId: string,
  providedOwnership?: GroupedRecoveryOwnership,
  runtime: GroupedRecoveryExecutionRuntime = defaultRuntime,
): Promise<void> {
  const initial = await readGroupedRecoveryPlan(planId);
  if (!initial || (initial.state !== "approved" && initial.state !== "running")) return;

  const ownership: GroupedRecoveryOwnership | null = providedOwnership ?? (
    initial.ownerInstanceId && initial.ownerToken && typeof initial.fencingGeneration === "number" &&
      initial.leaseExpiresAt && initial.heartbeatAt
      ? {
        planId: initial.id,
        ownerInstanceId: initial.ownerInstanceId,
        ownerToken: initial.ownerToken,
        fencingGeneration: initial.fencingGeneration,
        leaseExpiresAt: initial.leaseExpiresAt,
        heartbeatAt: initial.heartbeatAt,
      }
      : null
  );
  if (!ownership) return;

  let ownershipLost = false;
  const heartbeat = setInterval(() => {
    if (ownershipLost) return;
    void renewGroupedRecoveryOwnership({
      ownership, leaseMs, now: Date.now(),
    }).then((renewed) => {
      if (!renewed) ownershipLost = true;
    }).catch(() => undefined);
  }, Math.max(25, heartbeatMs));
  heartbeat.unref?.();

  try {
    let plan = await persistOwnedProgress({
      ownership,
      expectedStates: ["approved", "running"],
      nextState: "running",
      items: initial.items,
    });
    if (!plan) return;

    for (const queued of plan.items) {
      if (ownershipLost) return;
      const renewed = await renewGroupedRecoveryOwnership({ ownership, leaseMs, now: Date.now() });
      if (!renewed) {
        ownershipLost = true;
        return;
      }

      const current = await readGroupedRecoveryPlan(planId);
      if (!current || (current.state !== "approved" && current.state !== "running") ||
          current.ownerToken !== ownership.ownerToken ||
          current.fencingGeneration !== ownership.fencingGeneration) {
        ownershipLost = true;
        return;
      }
      plan = current;

      if (plan.stopRequested) {
        await stopRemainingOwned(plan, ownership, plan.stopReason ?? "Administrator stopped remaining recovery work.");
        return;
      }

      const item = plan.items.find((row) => row.key === queued.key) ?? queued;
      if (item.state === "running" && item.runId) {
        const terminal = await waitForRun(item.runId);
        const finished = terminal ?? await readRun(item.runId);
        const reassessed = await inspectScopedRecovery(item.identity).catch(() => null);
        const itemState = !finished || finished.state === "queued" || finished.state === "running"
          ? "uncertain" : finished.state;
        const nextItems = updateItem(plan.items, item.key, {
          state: itemState,
          skipReason: itemState === "succeeded" ? undefined : finished?.reason,
          requests: finished?.requests ?? item.requests,
          observedUsdMicros: finished?.observedUsdMicros ?? item.observedUsdMicros,
          reassessedState: reassessed?.state,
        });
        const updated = await persistOwnedProgress({
          ownership, expectedStates: ["running"], items: nextItems,
        });
        if (!updated) {
          ownershipLost = true;
          await reconcileDispatchedItemAccounting({
            planId: plan.id,
            itemKey: item.key,
            runId: item.runId,
            state: itemState,
            skipReason: itemState === "succeeded" ? undefined : finished?.reason,
            requests: finished?.requests ?? item.requests,
            observedUsdMicros: finished?.observedUsdMicros ?? item.observedUsdMicros,
            reassessedState: reassessed?.state,
            now: Date.now(),
          });
          return;
        }
        plan = updated;
        if (itemState === "uncertain") {
          await stopRemainingOwned(plan, ownership, "Provider outcome is uncertain. Remaining recovery work was stopped.");
          return;
        }
        continue;
      }
      if (item.state !== "pending") continue;

      if (!isScopedLocalizationRecoveryEnabled() || !approvedRecoveryModel()) {
        await stopRemainingOwned(plan, ownership, "Scoped recovery configuration is no longer available.");
        return;
      }
      let pricing = await readWebUiGeminiPricingSettings();
      if (pricing.status !== "current" || pricing.revision !== plan.pricingRevision) {
        await stopRemainingOwned(plan, ownership, "The approved pricing revision changed or expired.");
        return;
      }
      if (plan.consumedRequests >= plan.maxRequests) {
        await stopRemainingOwned(plan, ownership, "The approved request allowance is exhausted.");
        return;
      }

      // Wait for the shared global provider pacing window before authorizing grouped CT work,
      // then revalidate ownership, stop state, pricing, expiry, and remaining approved limits.
      if (item.identity.owner === "ct") {
        let pacingWaits = 0;
        const maxGroupedPacingWaits = 3;
        let waitedForPacing = false;
        while (pacingWaits < maxGroupedPacingWaits) {
          const pacing = await readLocalizationProviderPacing();
          if (!pacing.blocked || !pacing.nextProviderRequestAt) break;
          pacingWaits += 1;
          waitedForPacing = true;
          let lastStopCheckAt = 0;
          await waitForLocalizationProviderPacingWindow(pacing.nextProviderRequestAt, {
            shouldStop: async () => {
              if (ownershipLost) return true;
              const now = Date.now();
              if (now - lastStopCheckAt < pollMs) return false;
              lastStopCheckAt = now;
              const latest = await readGroupedRecoveryPlan(planId);
              if (!latest || latest.state !== "running" ||
                  latest.ownerToken !== ownership.ownerToken ||
                  latest.fencingGeneration !== ownership.fencingGeneration) {
                ownershipLost = true;
                return true;
              }
              return latest.stopRequested;
            },
          });
          if (ownershipLost) return;
          const postWaitRenewed = await renewGroupedRecoveryOwnership({
            ownership, leaseMs, now: Date.now(),
          });
          if (!postWaitRenewed) {
            ownershipLost = true;
            return;
          }
          const postWaitPlan = await readGroupedRecoveryPlan(planId);
          if (!postWaitPlan || postWaitPlan.state !== "running" ||
              postWaitPlan.ownerToken !== ownership.ownerToken ||
              postWaitPlan.fencingGeneration !== ownership.fencingGeneration) {
            ownershipLost = true;
            return;
          }
          plan = postWaitPlan;
          if (plan.stopRequested) {
            await stopRemainingOwned(plan, ownership, plan.stopReason ?? "Administrator stopped remaining recovery work.");
            return;
          }
        }
        if (waitedForPacing) {
          if (!isScopedLocalizationRecoveryEnabled() || !approvedRecoveryModel()) {
            await stopRemainingOwned(plan, ownership, "Scoped recovery configuration is no longer available.");
            return;
          }
          pricing = await readWebUiGeminiPricingSettings();
          if (pricing.status !== "current" || pricing.revision !== plan.pricingRevision ||
              Date.now() >= Date.parse(pricing.policy.verifyBy)) {
            await stopRemainingOwned(plan, ownership, "The approved pricing revision changed or expired.");
            return;
          }
          if (plan.consumedRequests >= plan.maxRequests) {
            await stopRemainingOwned(plan, ownership, "The approved request allowance is exhausted.");
            return;
          }
        }
      }

      let qualified;
      try {
        qualified = await qualifyScopedLocalizationRecovery({
          actorUserId: plan.actorUserId, languageId: item.languageId, identity: item.identity,
        });
      } catch {
        const updated = await persistOwnedProgress({
          ownership,
          expectedStates: ["running"],
          items: updateItem(plan.items, item.key, {
            state: "skipped", skipReason: "Recovery eligibility could not be rechecked.",
          }),
        });
        if (!updated) return;
        plan = updated;
        continue;
      }
      if (qualified.state !== "ready" || !qualified.basis || qualified.maxRequests == null ||
          qualified.estimatedUsdMicros == null) {
        const updated = await persistOwnedProgress({
          ownership,
          expectedStates: ["running"],
          items: updateItem(plan.items, item.key, { state: "skipped", skipReason: qualified.reason }),
        });
        if (!updated) return;
        plan = updated;
        continue;
      }
      const evidence = await inspectScopedRecovery(item.identity);
      if (evidence.state !== "gap" || recoveryBasis(evidence) !== qualified.basis) {
        const updated = await persistOwnedProgress({
          ownership,
          expectedStates: ["running"],
          items: updateItem(plan.items, item.key, {
            state: "skipped", skipReason: "The current gap or execution plan changed.",
          }),
        });
        if (!updated) return;
        plan = updated;
        continue;
      }
      if (plan.consumedRequests + qualified.maxRequests > plan.maxRequests ||
          modeledCostUsed(plan.items) + qualified.estimatedUsdMicros > plan.estimatedUsdMicros) {
        await stopRemainingOwned(plan, ownership, "The approved request or modeled cost allowance is exhausted.");
        return;
      }
      if (qualified.maxRequests > item.maxRequests || qualified.estimatedUsdMicros > item.estimatedUsdMicros) {
        const updated = await persistOwnedProgress({
          ownership,
          expectedStates: ["running"],
          items: updateItem(plan.items, item.key, {
            state: "skipped", skipReason: "Fresh authorization would exceed the approved recovery consent.",
          }),
        });
        if (!updated) return;
        plan = updated;
        continue;
      }

      const preview = await previewScopedLocalizationRecovery({
        actorUserId: plan.actorUserId, languageId: item.languageId, identity: item.identity,
      });
      if (preview.state !== "ready" || !preview.token || (preview.maxRequests ?? 0) > item.maxRequests ||
          (preview.estimatedUsdMicros ?? 0) > item.estimatedUsdMicros) {
        const updated = await persistOwnedProgress({
          ownership,
          expectedStates: ["running"],
          items: updateItem(plan.items, item.key, {
            state: "skipped", skipReason: preview.reason || "Fresh recovery authorization was refused.",
          }),
        });
        if (!updated) return;
        plan = updated;
        continue;
      }

      if (beforeDispatchHook) {
        await beforeDispatchHook({ planId, item, ownership, runtime });
      }

      // Mandatory pre-dispatch ownership & stop check: lease loss between qualification
      // and dispatch must never authorize paid provider work.
      if (ownershipLost) return;
      const preDispatchOwnership = await renewGroupedRecoveryOwnership({
        ownership, leaseMs, now: Date.now(),
      });
      if (!preDispatchOwnership) {
        ownershipLost = true;
        return;
      }
      const preDispatchPlan = await readGroupedRecoveryPlan(planId);
      if (!preDispatchPlan || preDispatchPlan.state !== "running" ||
          preDispatchPlan.ownerToken !== ownership.ownerToken ||
          preDispatchPlan.fencingGeneration !== ownership.fencingGeneration) {
        ownershipLost = true;
        return;
      }
      plan = preDispatchPlan;
      if (plan.stopRequested) {
        await stopRemainingOwned(plan, ownership, plan.stopReason ?? "Administrator stopped remaining recovery work.");
        return;
      }

      let run: LocalizationRecoveryRun;
      try {
        run = await approveScopedLocalizationRecovery({
          actorUserId: plan.actorUserId,
          languageId: item.languageId,
          token: preview.token,
          groupedAuthorization: {
            ownership,
            itemKey: item.key,
            leaseMs,
          },
        });
      } catch (error) {
        if (error instanceof GroupedRecoveryOwnershipLostError) {
          ownershipLost = true;
          return;
        }
        if (error instanceof GroupedRecoveryAuthorizationStoppedError) {
          const stoppedLatest = await readGroupedRecoveryPlan(planId);
          if (stoppedLatest && (stoppedLatest.state === "approved" || stoppedLatest.state === "running") &&
              stoppedLatest.ownerToken === ownership.ownerToken &&
              stoppedLatest.fencingGeneration === ownership.fencingGeneration) {
            await stopRemainingOwned(
              stoppedLatest, ownership, stoppedLatest.stopReason ?? error.message,
            );
          }
          return;
        }
        const updated = await persistOwnedProgress({
          ownership,
          expectedStates: ["running"],
          items: updateItem(plan.items, item.key, {
            state: "skipped",
            skipReason: error instanceof Error ? error.message : "Recovery approval was refused.",
          }),
        });
        if (!updated) return;
        plan = updated;
        continue;
      }

      // Item linkage (state: "running", runId: run.id) was committed atomically inside
      // approveScopedLocalizationRecovery's transaction alongside run creation & enqueue.
      plan = (await readGroupedRecoveryPlan(planId)) ?? {
        ...plan,
        items: updateItem(plan.items, item.key, { state: "running", runId: run.id }),
      };

      const terminal = await waitForRun(run.id);
      const finished = terminal ?? run;
      const reassessed = await inspectScopedRecovery(item.identity).catch(() => null);
      const itemState = finished.state === "queued" || finished.state === "running" ? "uncertain" : finished.state;

      if (!ownershipLost) {
        const updated = await persistOwnedProgress({
          ownership,
          expectedStates: ["running"],
          items: updateItem(plan.items, item.key, {
            state: itemState,
            skipReason: itemState === "succeeded" ? undefined : finished.reason,
            requests: finished.requests,
            observedUsdMicros: finished.observedUsdMicros,
            reassessedState: reassessed?.state,
          }),
        });
        if (updated) {
          plan = updated;
          if (itemState === "uncertain") {
            await stopRemainingOwned(plan, ownership, "Provider outcome is uncertain. Remaining recovery work was stopped.");
            return;
          }
          continue;
        }
        ownershipLost = true;
      }

      // Ownership was lost after atomic dispatch: preserve accounting for this already-dispatched
      // run without touching plan.state, any other item, or another executor's fence.
      await reconcileDispatchedItemAccounting({
        planId: plan.id,
        itemKey: item.key,
        runId: run.id,
        state: itemState,
        skipReason: itemState === "succeeded" ? undefined : finished.reason,
        requests: finished.requests,
        observedUsdMicros: finished.observedUsdMicros,
        reassessedState: reassessed?.state,
        now: Date.now(),
      });
      return;
    }

    if (ownershipLost) return;
    const latest = await readGroupedRecoveryPlan(planId);
    if (!latest || latest.state !== "running" ||
        latest.ownerToken !== ownership.ownerToken ||
        latest.fencingGeneration !== ownership.fencingGeneration) {
      return;
    }
    plan = latest;
    if (plan.stopRequested) {
      await stopRemainingOwned(plan, ownership, plan.stopReason ?? "Administrator stopped remaining recovery work.");
      return;
    }
    const completed = await persistOwnedProgress({
      ownership,
      expectedStates: ["running"],
      nextState: "completed",
      items: plan.items,
      unsetStopReason: true,
      requireNotStopRequested: true,
    });
    if (completed) {
      await releaseGroupedRecoveryExecution(ownership);
      return;
    }
    // Check whether completion failed because stopRequested raced in right at the end.
    const afterRace = await readGroupedRecoveryPlan(planId);
    if (afterRace && afterRace.state === "running" && afterRace.stopRequested &&
        afterRace.ownerToken === ownership.ownerToken &&
        afterRace.fencingGeneration === ownership.fencingGeneration) {
      await stopRemainingOwned(
        afterRace, ownership, afterRace.stopReason ?? "Administrator stopped remaining recovery work.",
      );
    }
  } finally {
    clearInterval(heartbeat);
  }
}

export async function haltInterruptedGroupedRecoveryPlans(input?: {
  now?: number;
}): Promise<{ halted: number; skippedActive: number }> {
  const interrupted = await listInterruptedGroupedRecoveryPlans();
  let halted = 0;
  let skippedActive = 0;

  for (const candidate of interrupted) {
    const now = input?.now ?? Date.now();
    const outcome = await runMongoTransaction(async (session) => {
      const plan = await readGroupedRecoveryPlan(candidate.id, session);
      if (!plan || (plan.state !== "approved" && plan.state !== "running")) return "noop" as const;
      const fence = await readGroupedRecoveryFence(session);
      if (isGroupedOwnershipLive(plan, fence, now)) {
        return "active" as const;
      }

      const items: LocalizationRecoveryPlanItem[] = [];
      for (const item of plan.items) {
        if (item.runId) {
          const rawRun = await recoveryRuns().findOne({ _id: item.runId, documentType: "run" }, { session });
          const run = rawRun ? projectRecoveryRun(rawRun, now) : null;
          if (run) {
            const state = run.state === "queued" || run.state === "running" ? "uncertain" as const : run.state;
            items.push({
              ...item,
              state,
              skipReason: state === "succeeded" ? undefined : run.reason,
              requests: run.requests,
              observedUsdMicros: run.observedUsdMicros,
            });
            continue;
          }
          if (item.state === "running") {
            items.push({
              ...item,
              state: "uncertain" as const,
              skipReason: "API restarted or execution lease expired while this recovery run was active. Inspect run status before retrying.",
            });
            continue;
          }
          items.push(item);
          continue;
        }
        if (item.state === "pending" || item.state === "running") {
          items.push({
            ...item,
            state: "stopped" as const,
            skipReason: "API restarted or execution ownership expired before this identity was dispatched. Build a new plan for remaining work.",
          });
          continue;
        }
        items.push(item);
      }

      const counts = recount(items);
      const nowIso = new Date(now).toISOString();
      const updated = await groupedRecoveryPlans().updateOne(
        {
          _id: plan.id,
          documentType: "grouped_plan",
          state: plan.state,
          updatedAt: plan.updatedAt,
        },
        {
          $set: {
            items,
            consumedRequests: counts.consumedRequests,
            observedUsdMicros: counts.observedUsdMicros,
            state: "stopped",
            stopRequested: true,
            stopReason: "API restarted or execution ownership expired. Unstarted paid recovery was not resumed.",
            leaseExpiresAt: nowIso,
            updatedAt: nowIso,
          },
        },
        { session },
      );
      if (updated.matchedCount !== 1) return "noop" as const;

      if (fence && fence.planId === plan.id) {
        await releaseExpiredGroupedRecoveryFence(fence, session);
      }
      return "halted" as const;
    }, recoveryTransaction);

    if (outcome === "halted") halted += 1;
    else if (outcome === "active") skippedActive += 1;
  }

  return { halted, skippedActive };
}
