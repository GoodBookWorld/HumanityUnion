import { randomUUID } from "node:crypto";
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
  GROUPED_RECOVERY_ITEM_WAIT_MS,
  GROUPED_RECOVERY_PLAN_TTL_MS,
  GROUPED_RECOVERY_POLL_MS,
  groupedRecoveryPlanDigest,
} from "./grouped-localization-recovery-contract.js";
import { discoverGroupedLocalizationRecovery } from "./grouped-localization-recovery-planner.js";
import {
  claimGroupedRecoveryExecution,
  insertGroupedRecoveryPlan,
  listInterruptedGroupedRecoveryPlans,
  markGroupedRecoveryStopRequested,
  readCurrentGroupedRecoveryPlan,
  readGroupedRecoveryPlan,
  releaseGroupedRecoveryExecution,
  replaceGroupedRecoveryPlan,
  type GroupedRecoveryPlanDocument,
} from "./grouped-localization-recovery-store.js";
import { approvedRecoveryModel, inspectScopedRecovery } from "./scoped-localization-recovery-evidence.js";
import { isScopedLocalizationRecoveryEnabled, recoveryBasis } from "./scoped-localization-recovery-contract.js";
import {
  approveScopedLocalizationRecovery,
  previewScopedLocalizationRecovery,
  qualifyScopedLocalizationRecovery,
} from "./scoped-localization-recovery.service.js";
import {
  projectRecoveryRun, recoveryReadOptions, recoveryRuns, recoveryTransaction,
} from "./scoped-localization-recovery-store.js";

const idPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const running = new Set<string>();

let dispatchPump: (() => Promise<void>) | null = null;
let waitMs = GROUPED_RECOVERY_ITEM_WAIT_MS;
let pollMs = GROUPED_RECOVERY_POLL_MS;

export function setGroupedRecoveryDispatchPumpForTests(pump: (() => Promise<void>) | null): void {
  dispatchPump = pump;
}

export function setGroupedRecoveryTimingForTests(input: { waitMs?: number; pollMs?: number } | null): void {
  waitMs = input?.waitMs ?? GROUPED_RECOVERY_ITEM_WAIT_MS;
  pollMs = input?.pollMs ?? GROUPED_RECOVERY_POLL_MS;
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

async function persist(plan: GroupedRecoveryPlanDocument, expected?: GroupedRecoveryPlanDocument["state"]) {
  const latest = expected ? null : await readGroupedRecoveryPlan(plan.id);
  const stopRequested = Boolean(plan.stopRequested || latest?.stopRequested);
  const stopReason = plan.stopReason ?? latest?.stopReason;
  const next = {
    ...plan,
    stopRequested,
    ...(stopReason ? { stopReason } : {}),
    ...recount(plan.items),
    updatedAt: new Date().toISOString(),
  };
  await replaceGroupedRecoveryPlan(next, expected);
  return next;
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
    return persist({ ...plan, state: "expired", stopReason: "Plan confirmation expired." }, "offered")
      .catch(() => plan);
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
  actorUserId: string; planId: string;
}): Promise<LocalizationRecoveryPlan> {
  const plan = await loadOwnedPlan(input.actorUserId, input.planId);
  if (plan.state === "approved" || plan.state === "running") {
    kickGroupedRecoveryPlan(plan.id);
    return publicPlan(plan);
  }
  if (plan.state === "completed" || plan.state === "stopped" || plan.state === "expired") {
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

  const approved = await runMongoTransaction(async (session) => {
    const current = await readGroupedRecoveryPlan(plan.id, session);
    if (!current) throw new WebUiMessagePackRevisionConflictError("Recovery plan not found.");
    if (current.state !== "offered") return current;
    if (Date.parse(current.expiresAt) <= Date.now()) {
      throw new WebUiMessagePackRevisionConflictError("Recovery plan confirmation expired. Build a fresh plan.");
    }
    await claimGroupedRecoveryExecution(current.id, session);
    const next: GroupedRecoveryPlanDocument = {
      ...current, state: "approved", approvedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    await replaceGroupedRecoveryPlan(next, "offered", session);
    await recordAudit({
      actorParticipantId: current.participantId, action: "localization.grouped_recovery.approve",
      targetType: "localization_recovery_plan", targetId: current.id,
      afterSummary: `items=${current.items.length}; maxRequests=${current.maxRequests}; estimatedUsdMicros=${current.estimatedUsdMicros}; pricingRevision=${current.pricingRevision}`,
    }, session);
    return next;
  }, recoveryTransaction);

  kickGroupedRecoveryPlan(approved.id);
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

function kickGroupedRecoveryPlan(planId: string) {
  if (running.has(planId)) return;
  running.add(planId);
  void executeGroupedRecoveryPlan(planId).catch(async () => {
    const plan = await readGroupedRecoveryPlan(planId);
    if (plan && (plan.state === "approved" || plan.state === "running")) {
      await stopRemaining(plan, "Grouped recovery stopped after an unexpected execution error.");
    }
  }).finally(() => running.delete(planId));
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

async function stopRemaining(
  plan: GroupedRecoveryPlanDocument,
  reason: string,
): Promise<GroupedRecoveryPlanDocument> {
  const items = plan.items.map((item) => item.state === "pending"
    ? { ...item, state: "stopped" as const, skipReason: reason }
    : item);
  const next = await persist({
    ...plan, items, state: "stopped", stopRequested: true, stopReason: reason,
  });
  await releaseGroupedRecoveryExecution(plan.id);
  return next;
}

export async function executeGroupedRecoveryPlan(planId: string): Promise<void> {
  let plan = await readGroupedRecoveryPlan(planId);
  if (!plan || (plan.state !== "approved" && plan.state !== "running")) return;
  plan = await persist({ ...plan, state: "running" });

  for (const queued of plan.items) {
    plan = (await readGroupedRecoveryPlan(planId)) ?? plan;
    if (plan.stopRequested) {
      await stopRemaining(plan, plan.stopReason ?? "Administrator stopped remaining recovery work.");
      return;
    }
    const item = plan.items.find((row) => row.key === queued.key) ?? queued;
    if (item.state === "running" && item.runId) {
      const terminal = await waitForRun(item.runId);
      const finished = terminal ?? await readRun(item.runId);
      const reassessed = await inspectScopedRecovery(item.identity).catch(() => null);
      const itemState = !finished || finished.state === "queued" || finished.state === "running"
        ? "uncertain" : finished.state;
      plan = await persist({
        ...plan,
        items: updateItem(plan.items, item.key, {
          state: itemState,
          skipReason: itemState === "succeeded" ? undefined : finished?.reason,
          requests: finished?.requests ?? item.requests,
          observedUsdMicros: finished?.observedUsdMicros ?? item.observedUsdMicros,
          reassessedState: reassessed?.state,
        }),
      });
      if (itemState === "uncertain") {
        await stopRemaining(plan, "Provider outcome is uncertain. Remaining recovery work was stopped.");
        return;
      }
      continue;
    }
    if (item.state !== "pending") continue;
    if (!isScopedLocalizationRecoveryEnabled() || !approvedRecoveryModel()) {
      await stopRemaining(plan, "Scoped recovery configuration is no longer available.");
      return;
    }
    const pricing = await readWebUiGeminiPricingSettings();
    if (pricing.status !== "current" || pricing.revision !== plan.pricingRevision) {
      await stopRemaining(plan, "The approved pricing revision changed or expired.");
      return;
    }
    if (plan.consumedRequests >= plan.maxRequests) {
      await stopRemaining(plan, "The approved request allowance is exhausted.");
      return;
    }

    let qualified;
    try {
      qualified = await qualifyScopedLocalizationRecovery({
        actorUserId: plan.actorUserId, languageId: item.languageId, identity: item.identity,
      });
    } catch {
      plan = await persist({
        ...plan,
        items: updateItem(plan.items, item.key, {
          state: "skipped", skipReason: "Recovery eligibility could not be rechecked.",
        }),
      });
      continue;
    }
    if (qualified.state !== "ready" || !qualified.basis || qualified.maxRequests == null ||
        qualified.estimatedUsdMicros == null) {
      plan = await persist({
        ...plan,
        items: updateItem(plan.items, item.key, { state: "skipped", skipReason: qualified.reason }),
      });
      continue;
    }
    const evidence = await inspectScopedRecovery(item.identity);
    if (evidence.state !== "gap" || recoveryBasis(evidence) !== qualified.basis) {
      plan = await persist({
        ...plan,
        items: updateItem(plan.items, item.key, {
          state: "skipped", skipReason: "The current gap or execution plan changed.",
        }),
      });
      continue;
    }
    if (plan.consumedRequests + qualified.maxRequests > plan.maxRequests ||
        modeledCostUsed(plan.items) + qualified.estimatedUsdMicros > plan.estimatedUsdMicros) {
      await stopRemaining(plan, "The approved request or modeled cost allowance is exhausted.");
      return;
    }
    if (qualified.maxRequests > item.maxRequests || qualified.estimatedUsdMicros > item.estimatedUsdMicros) {
      plan = await persist({
        ...plan,
        items: updateItem(plan.items, item.key, {
          state: "skipped", skipReason: "Fresh authorization would exceed the approved recovery consent.",
        }),
      });
      continue;
    }

    const preview = await previewScopedLocalizationRecovery({
      actorUserId: plan.actorUserId, languageId: item.languageId, identity: item.identity,
    });
    if (preview.state !== "ready" || !preview.token || (preview.maxRequests ?? 0) > item.maxRequests ||
        (preview.estimatedUsdMicros ?? 0) > item.estimatedUsdMicros) {
      plan = await persist({
        ...plan,
        items: updateItem(plan.items, item.key, {
          state: "skipped", skipReason: preview.reason || "Fresh recovery authorization was refused.",
        }),
      });
      continue;
    }

    let run: LocalizationRecoveryRun;
    try {
      run = await approveScopedLocalizationRecovery({
        actorUserId: plan.actorUserId, languageId: item.languageId, token: preview.token,
      });
    } catch (error) {
      plan = await persist({
        ...plan,
        items: updateItem(plan.items, item.key, {
          state: "skipped",
          skipReason: error instanceof Error ? error.message : "Recovery approval was refused.",
        }),
      });
      continue;
    }

    plan = await persist({
      ...plan,
      items: updateItem(plan.items, item.key, { state: "running", runId: run.id }),
    });
    const terminal = await waitForRun(run.id);
    const finished = terminal ?? run;
    const reassessed = await inspectScopedRecovery(item.identity).catch(() => null);
    const itemState = finished.state === "queued" || finished.state === "running" ? "uncertain" : finished.state;
    plan = await persist({
      ...plan,
      items: updateItem(plan.items, item.key, {
        state: itemState,
        skipReason: itemState === "succeeded" ? undefined : finished.reason,
        requests: finished.requests,
        observedUsdMicros: finished.observedUsdMicros,
        reassessedState: reassessed?.state,
      }),
    });
    if (itemState === "uncertain") {
      await stopRemaining(plan, "Provider outcome is uncertain. Remaining recovery work was stopped.");
      return;
    }
  }

  plan = (await readGroupedRecoveryPlan(planId)) ?? plan;
  if (plan.stopRequested) {
    await stopRemaining(plan, plan.stopReason ?? "Administrator stopped remaining recovery work.");
    return;
  }
  await persist({ ...plan, state: "completed", stopReason: undefined });
  await releaseGroupedRecoveryExecution(plan.id);
}

export async function haltInterruptedGroupedRecoveryPlans(): Promise<{ halted: number }> {
  const interrupted = await listInterruptedGroupedRecoveryPlans();
  let halted = 0;
  for (const plan of interrupted) {
    const items = [...plan.items];
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index]!;
      if (item.runId) {
        const run = await readRun(item.runId);
        if (run) {
          items[index] = {
            ...item,
            state: run.state === "queued" || run.state === "running" ? "uncertain" : run.state,
            skipReason: run.state === "succeeded" ? undefined : run.reason,
            requests: run.requests,
            observedUsdMicros: run.observedUsdMicros,
          };
        } else if (item.state === "running") {
          items[index] = {
            ...item,
            state: "uncertain",
            skipReason: "API restarted while this recovery run was active. Inspect run status before retrying.",
          };
        }
      } else if (item.state === "pending" || item.state === "running") {
        items[index] = {
          ...item, state: "stopped",
          skipReason: "API restarted before this identity was dispatched. Build a new plan for remaining work.",
        };
      }
    }
    await persist({
      ...plan, items, state: "stopped", stopRequested: true,
      stopReason: "API restarted. Unstarted paid recovery was not resumed.",
    });
    await releaseGroupedRecoveryExecution(plan.id);
    halted += 1;
  }
  return { halted };
}
