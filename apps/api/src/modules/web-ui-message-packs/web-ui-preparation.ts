import { randomUUID } from "node:crypto";
import type { LocalizationGeminiPreparation } from "@hu/types";

import { WebUiMessagePackRevisionConflictError } from "./web-ui-message-pack.errors.js";
import { translationReviewDigest } from "./plan-translation-review.js";
import { prepareTranslationReviewCandidate } from "./discover-translation-candidates.js";
import { translateWebUiProviderBatch } from "./web-ui-draft-builder.js";
import {
  WEB_UI_PREPARATION_MAX_OUTPUTS,
  WEB_UI_PREPARATION_MAX_RUNS,
  WEB_UI_PREPARATION_VALIDATION_VERSION,
  type WebUiMissingPreparation,
  type WebUiPreparationBatch,
  type WebUiPreparationLedger,
  type WebUiPreparationRun,
  type WebUiPreparationUsage,
} from "./web-ui-preparation-contract.js";
import {
  getWebUiPreparationProvider,
  type WebUiPreparationProvider,
  type WebUiPreparationProviderPolicy,
} from "./web-ui-preparation-provider.js";
import {
  compareAndSetWebUiPreparationLedger,
  readWebUiPreparationLedger,
} from "./web-ui-preparation-store.js";

const APPROVAL_WINDOW_MS = 5 * 60_000;
const EXECUTION_LEASE_MS = 2 * 60_000;
const MAX_LOCALES = 2;
const MAX_KEYS = 3;
const MAX_ATTEMPTS = 4;
const MAX_COST_MICROS = 50_000;
const EMPTY: WebUiPreparationLedger = { revision: 0, active: null, history: [], outputs: [] };
const conflict = () => new WebUiMessagePackRevisionConflictError(
  "The Gemini preparation offer expired or changed. Check synchronization status again.",
);

export type WebUiPreparationScope = {
  readonly catalogIdentity: string;
  readonly batches: readonly WebUiPreparationBatch[];
  /** Observed authorization snapshot; not part of the durable preparation ledger. */
  readonly catalogWriteEpochs?: ReadonlyMap<string, number>;
};

export type WebUiPreparationDependencies = {
  provider: () => WebUiPreparationProvider | null | Promise<WebUiPreparationProvider | null>;
  read: typeof readWebUiPreparationLedger;
  cas: typeof compareAndSetWebUiPreparationLedger;
  now: () => number;
};

const production: WebUiPreparationDependencies = {
  provider: getWebUiPreparationProvider,
  read: readWebUiPreparationLedger,
  cas: compareAndSetWebUiPreparationLedger,
  now: Date.now,
};
export async function inspectWebUiPreparation(deps = production) {
  let ledger: WebUiPreparationLedger;
  try {
    ledger = await deps.read() ?? EMPTY;
  } catch {
    return { ledger: null, provider: null };
  }
  try {
    return { ledger, provider: await deps.provider() };
  } catch {
    // Pricing outages must not hide previously validated drafts or run evidence.
    return { ledger, provider: null };
  }
}

function policyTuple(policy: WebUiPreparationProviderPolicy) {
  return [
    policy.model, policy.inputTokenLimit, policy.outputTokenLimit, policy.thinkingTokenLimit,
    policy.priceBasis, policy.priceExpiresAt, policy.inputAccountingVersion, policy.countRequestsPerAttempt,
    policy.maxAttemptCostMicros, policy.estimatedAttemptCostMicros,
    ...(policy.costMode ? [policy.costMode] : []),
    ...(policy.priceRevision ? [policy.priceRevision] : []),
  ];
}

function safePolicy(policy: WebUiPreparationProviderPolicy) {
  return Boolean(policy.model.trim() && policy.priceBasis.trim()) &&
    Boolean(policy.inputAccountingVersion.trim()) && Number.isSafeInteger(policy.priceExpiresAt) &&
    (policy.countRequestsPerAttempt === 0 || policy.countRequestsPerAttempt === 1) &&
    (policy.costMode === undefined || (policy.costMode === "estimated-allowance" &&
      policy.countRequestsPerAttempt === 1 && policy.maxAttemptCostMicros > 0)) &&
    [policy.inputTokenLimit, policy.outputTokenLimit].every(
      (n) => Number.isSafeInteger(n) && n > 0,
    ) &&
    Number.isSafeInteger(policy.maxAttemptCostMicros) && policy.maxAttemptCostMicros >= 0 &&
    (policy.maxAttemptCostMicros > 0 || policy.estimatedAttemptCostMicros === 0) &&
    Number.isSafeInteger(policy.thinkingTokenLimit) && policy.thinkingTokenLimit >= 0 &&
    policy.thinkingTokenLimit <= policy.outputTokenLimit &&
    (policy.estimatedAttemptCostMicros === null ||
      (Number.isSafeInteger(policy.estimatedAttemptCostMicros) && policy.estimatedAttemptCostMicros >= 0 &&
        policy.estimatedAttemptCostMicros <= policy.maxAttemptCostMicros));
}

function sourceKey({ locale, path, source }: WebUiMissingPreparation) {
  return translationReviewDigest([locale, path, source]);
}

function expired(run: WebUiPreparationRun, now: number) {
  return now >= run.leaseUntil || now >= run.expiresAt;
}

function historicalRun(run: WebUiPreparationRun): WebUiPreparationRun {
  if (run.status !== "running") return run;
  return {
    ...run,
    status: run.attempts.some(({ status }) => status === "reserved" || status === "uncertain")
      ? "uncertain" : "failed",
  };
}

function availableBatches(scope: WebUiPreparationScope, ledger: WebUiPreparationLedger) {
  const prior = [...ledger.history, ...(ledger.active ? [ledger.active] : [])];
  const reserved = new Set([
    ...prior.flatMap(({ attempts }) => attempts.flatMap(({ items }) => items)),
    ...ledger.outputs.map(({ key }) => key),
  ]);
  const batches: WebUiPreparationBatch[] = [];
  let remaining = MAX_KEYS;
  for (const batch of scope.batches) {
    const items = batch.items.filter((item) => !reserved.has(sourceKey(item))).slice(0, remaining);
    if (!items.length) continue;
    batches.push({ ...batch, items });
    remaining -= items.length;
    if (!remaining || batches.length === MAX_LOCALES) break;
  }
  return batches;
}

function offered(scope: WebUiPreparationScope, ledger: WebUiPreparationLedger, provider: WebUiPreparationProvider, now: number) {
  if (ledger.history.length + Number(ledger.active !== null) >= WEB_UI_PREPARATION_MAX_RUNS ||
      ledger.outputs.length > WEB_UI_PREPARATION_MAX_OUTPUTS - MAX_KEYS ||
      (ledger.active?.status === "running" && !expired(ledger.active, now))) return null;
  const policy = { ...provider.policy };
  if (!safePolicy(policy) || now >= policy.priceExpiresAt) return null;
  const batches = availableBatches(scope, ledger);
  if (!batches.length) return null;
  const maxAttempts = Math.min(MAX_ATTEMPTS, batches.length * 2);
  const modeledMaxCostMicros = maxAttempts * policy.maxAttemptCostMicros;
  if (modeledMaxCostMicros > MAX_COST_MICROS) return null;
  const estimated = policy.costMode === "estimated-allowance";
  const maxCostMicros = estimated ? MAX_COST_MICROS : modeledMaxCostMicros;
  const maxCountRequests = maxAttempts * policy.countRequestsPerAttempt;
  const expiresAt = Math.min(policy.priceExpiresAt, (Math.floor(now / APPROVAL_WINDOW_MS) + 1) * APPROVAL_WINDOW_MS);
  const { catalogWriteEpochs } = scope;
  const token = translationReviewDigest([
    WEB_UI_PREPARATION_VALIDATION_VERSION, ledger.revision, scope.catalogIdentity,
    batches, policyTuple(policy), maxAttempts, maxCostMicros, expiresAt,
    ...(catalogWriteEpochs ? [
      ["catalog-write-epochs-v1", batches.map(({ locale }) => [locale, catalogWriteEpochs.get(locale)])],
    ] : []),
  ]);
  const offer = {
    token,
    languages: batches.map(({ locale, items }) => ({ locale, count: items.length })),
    model: policy.model,
    inputTokenLimit: policy.inputTokenLimit,
    outputTokenLimit: policy.outputTokenLimit,
    thinkingTokenLimit: policy.thinkingTokenLimit,
    maxAttempts,
    ...(maxCountRequests > 0 && { maxCountRequests }),
    ...(estimated && { costMode: policy.costMode, modeledMaxCostMicros }),
    maxCostMicros,
    estimatedCostMicros: policy.estimatedAttemptCostMicros === null ? null :
      batches.length * policy.estimatedAttemptCostMicros,
    priceBasis: policy.priceBasis,
    expiresAt: new Date(expiresAt).toISOString(),
  };
  return { offer, batches, expiresAt };
}

export function reportWebUiPreparation(
  scope: WebUiPreparationScope,
  ledger: WebUiPreparationLedger | null,
  provider: WebUiPreparationProvider | null,
  now = Date.now(),
): LocalizationGeminiPreparation | undefined {
  const active = ledger?.active;
  if (!active && !scope.batches.some(({ items }) => items.length)) return undefined;
  const current = active && expired(active, now) ? historicalRun(active) : active;
  const offer = ledger && provider ? offered(scope, ledger, provider, now)?.offer : undefined;
  const generationAttempts = current?.attempts.filter(({ status }) => status !== "counting" && status !== "counted") ?? [];
  const usage = current?.costMode === "estimated-allowance"
    ? generationAttempts.map(({ usage }) => usage)
    : current?.attempts.map(({ usage }) => usage) ?? [];
  const sumUsage = (key: keyof WebUiPreparationUsage) =>
    usage.every((item) => item?.[key] != null) ? usage.reduce((sum, item) => sum + item![key]!, 0) : null;
  const reportedUsage = usage.length > 0 && (current?.costMode === "estimated-allowance"
    ? usage.some((item) => item !== null)
    : usage.every((item) =>
    item?.inputTokens != null && item.outputTokens != null && item.thinkingTokens != null,
    )) ? {
    inputTokens: sumUsage("inputTokens"),
    outputTokens: sumUsage("outputTokens"),
    thinkingTokens: sumUsage("thinkingTokens"),
  } : null;
  return {
    status: current?.status ?? (offer ? "idle" : "unavailable"),
    ...(offer && { offer }),
    ...(current && {
      result: {
        completed: ledger?.outputs.filter(({ runId }) => runId === current.id).length ?? 0,
        attempts: generationAttempts.length,
        ...(current.costMode && { costMode: current.costMode }),
        ...(current.maxCountRequests && {
          countRequestsReserved: current.attempts.filter(({ count }) => count !== undefined).length,
        }),
        reservedMicros: current.attempts.reduce((sum, attempt) => sum + attempt.reservedMicros, 0),
        reportedUsage,
        // The provider response is not a billing receipt.
        actualCostMicros: null,
      },
    }),
  };
}

function observedUsage(value: WebUiPreparationUsage | null): WebUiPreparationUsage | null {
  if (!value) return null;
  const safe = (n: number | null) => Number.isSafeInteger(n) && n! >= 0 ? n : null;
  return {
    inputTokens: safe(value.inputTokens),
    outputTokens: safe(value.outputTokens),
    thinkingTokens: safe(value.thinkingTokens),
  };
}

/** Explicit request only. Never resumes an interrupted paid attempt. */
export async function executeWebUiPreparation(input: {
  readonly token: string;
  readonly acceptEstimatedAllowance?: true;
  readonly approvedBy: string;
  readonly readScope: () => Promise<WebUiPreparationScope | null>;
}, deps = production): Promise<{ status: WebUiPreparationRun["status"] }> {
  const provider = await deps.provider();
  if (!provider) throw conflict();
  const [scope, stored] = await Promise.all([input.readScope(), deps.read()]);
  const ledger = stored ?? EMPTY;
  const now = deps.now();
  const approved = scope && offered(scope, ledger, provider, now);
  if (!approved || !scope || approved.offer.token !== input.token) throw conflict();
  const policy = { ...provider.policy };
  const estimated = policy.costMode === "estimated-allowance";
  if (estimated !== (input.acceptEstimatedAllowance === true)) throw conflict();
  const approvedPolicy = JSON.stringify(policyTuple(policy));
  const { offer, batches, expiresAt } = approved;
  let run: WebUiPreparationRun = {
    id: randomUUID(), approvedBy: input.approvedBy, approvedAt: now, expiresAt,
    leaseUntil: now + EXECUTION_LEASE_MS, catalogIdentity: scope.catalogIdentity,
    model: policy.model, priceBasis: policy.priceBasis, priceExpiresAt: policy.priceExpiresAt,
    ...(policy.priceRevision && { priceRevision: policy.priceRevision }),
    ...(policy.costMode && { costMode: policy.costMode }),
    inputAccountingVersion: policy.inputAccountingVersion, maxCountRequests: offer.maxCountRequests ?? 0,
    inputTokenLimit: policy.inputTokenLimit,
    outputTokenLimit: policy.outputTokenLimit, thinkingTokenLimit: policy.thinkingTokenLimit,
    validationVersion: WEB_UI_PREPARATION_VALIDATION_VERSION,
    maxAttempts: offer.maxAttempts, maxCostMicros: offer.maxCostMicros,
    estimatedCostMicros: offer.estimatedCostMicros, batches, attempts: [], status: "running",
  };
  let revision = ledger.revision;
  const history = ledger.active ? [...ledger.history, historicalRun(ledger.active)] : ledger.history;
  let outputs = ledger.outputs;
  async function save(next: WebUiPreparationRun, nextOutputs = outputs) {
    if (!await deps.cas(revision === 0 ? null : revision, { active: next, history, outputs: nextOutputs })) {
      throw conflict();
    }
    revision++;
    run = next;
    outputs = nextOutputs;
  }
  await save(run);

  async function assertCurrentPolicy() {
    const currentProvider = await deps.provider();
    if (!currentProvider || JSON.stringify(policyTuple(currentProvider.policy)) !== approvedPolicy ||
        expired(run, deps.now())) throw conflict();
    return currentProvider;
  }

  try {
    for (const batch of batches) {
      let batchAttempts = 0;
      const approvedWriteEpoch = scope.catalogWriteEpochs?.get(batch.locale);
      const byPath = new Map(batch.items.map((row) => [row.path, row]));
      const result = await translateWebUiProviderBatch({
        locale: batch.locale,
        englishFlat: Object.fromEntries(batch.items.map(({ path, source }) => [path, source])),
        keys: batch.items.map(({ path }) => path),
        terminologyContext: batch.context,
        translator: async (request) => {
          async function checkScope() {
            const currentScope = await input.readScope();
            const currentBatch = currentScope?.batches.find(({ locale }) => locale === batch.locale);
            const currentItems = new Set(currentBatch?.items.map((item) => JSON.stringify(item)));
            if (currentScope?.catalogIdentity !== run.catalogIdentity ||
                currentScope.catalogWriteEpochs?.get(batch.locale) !== approvedWriteEpoch ||
                currentBatch?.context !== batch.context ||
                currentBatch.glossaryVersion !== batch.glossaryVersion ||
                batch.items.some((item) => !currentItems.has(JSON.stringify(item)))) throw conflict();
          }
          const reserved = () => run.attempts.reduce((sum, attempt) => sum + attempt.reservedMicros, 0);
          await checkScope();
          const currentProvider = await assertCurrentPolicy();
          if (batchAttempts >= 2 || run.attempts.length >= run.maxAttempts ||
              reserved() + policy.maxAttemptCostMicros > run.maxCostMicros ||
              (policy.countRequestsPerAttempt && run.attempts.filter(({ count }) => count !== undefined).length >=
                (run.maxCountRequests ?? 0))) throw conflict();
          // The shared translator may ask once for omitted keys. Both calls
          // use this same reservation boundary; there is no other retry path.
          const keys: string[] = Object.keys(JSON.parse(request.text) as object);
          if (!keys.length || keys.some((key) => !byPath.has(key)) ||
              (batchAttempts === 0 && keys.length !== batch.items.length)) throw conflict();
          const prepared = currentProvider.prepare(request);
          const counted = prepared.countInput !== undefined;
          if (Number(counted) !== policy.countRequestsPerAttempt || !prepared.digest) throw conflict();
          // Recovery can request an omitted subset, but cannot count and send
          // the same exact body again in estimated mode.
          if (estimated && run.attempts.some(({ requestDigest }) => requestDigest === prepared.digest)) throw conflict();
          await assertCurrentPolicy();
          const index = run.attempts.length;
          await save({ ...run, attempts: [...run.attempts, {
            items: keys.map((key) => sourceKey(byPath.get(key)!)),
            reservedAt: deps.now(), reservedMicros: policy.maxAttemptCostMicros,
            status: counted ? "counting" : "reserved", usage: null, requestDigest: prepared.digest,
            ...(counted && { count: null }),
          }] });
          batchAttempts++;
          async function beforeDispatch(status: "counting" | "reserved") {
            await checkScope();
            await assertCurrentPolicy();
            if (run.attempts[index]?.status !== status || run.attempts[index]?.requestDigest !== prepared.digest ||
                reserved() > run.maxCostMicros) throw conflict();
          }
          if (prepared.countInput) {
            const count = await prepared.countInput(() => beforeDispatch("counting"));
            const { countedTokens, uncountedTokenUpperBound } = count;
            if (!Number.isSafeInteger(countedTokens) || countedTokens <= 0 ||
                (estimated ? uncountedTokenUpperBound !== null :
                  uncountedTokenUpperBound === null || !Number.isSafeInteger(uncountedTokenUpperBound) ||
                  uncountedTokenUpperBound < 0)) throw conflict();
            await save({
              ...run, attempts: run.attempts.map((attempt, i) => i === index ? {
                ...attempt, status: "counted", count,
              } : attempt),
            });
            if (countedTokens > policy.inputTokenLimit - (uncountedTokenUpperBound ?? 0)) throw conflict();
            await checkScope();
            await assertCurrentPolicy();
            // Record the paid dispatch right before handing off to the governor.
            await save({
              ...run, attempts: run.attempts.map((attempt, i) => i === index ? {
                ...attempt, status: "reserved",
              } : attempt),
            });
          }
          const { result: translated, usage: rawUsage } = await prepared.generate(() => beforeDispatch("reserved"));
          const usage = observedUsage(rawUsage);
          await save({
            ...run,
            attempts: run.attempts.map((attempt, i) => i === index ? {
              ...attempt, status: "responded", usage,
            } : attempt),
          });
          if (translated.providerId !== "gemini" || translated.isPlaceholder ||
              (usage?.inputTokens != null && usage.inputTokens > policy.inputTokenLimit) ||
              ((usage?.outputTokens ?? 0) + (usage?.thinkingTokens ?? 0) > policy.outputTokenLimit) ||
              (usage?.thinkingTokens != null && usage.thinkingTokens > policy.thinkingTokenLimit)) {
            throw new Error("The provider result did not match the approved execution policy.");
          }
          return translated;
        },
      });
      const prepared = batch.items.map((row) => {
        const target = result.values[row.path];
        const checked = prepareTranslationReviewCandidate({ ...row, published: {}, target }).candidate;
        if (!checked || checked.operation !== "insert" ||
            Buffer.byteLength(checked.target, "utf8") > 4_096) {
          throw new Error("Prepared wording is not structurally reviewable.");
        }
        return {
          key: sourceKey(row), locale: row.locale, path: row.path, source: row.source,
          target: checked.target, model: run.model, glossaryVersion: batch.glossaryVersion,
          validationVersion: run.validationVersion, runId: run.id,
        };
      });
      await save(run, [...outputs, ...prepared]);
    }
    await save({ ...run, status: "complete" });
  } catch {
    const failed = historicalRun(run);
    // If a write outcome is uncertain, leave the durable state alone; a stale
    // owner must not erase the reservation or take over another execution.
    await save(failed);
  }
  return { status: run.status };
}
