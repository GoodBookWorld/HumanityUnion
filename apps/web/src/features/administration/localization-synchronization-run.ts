import {
  normalizeLanguageRegistryLocaleKey,
  type LocalizationLanguagePlan,
  type LocalizationPreparedPublicationResult,
  type LocalizationSynchronizationPlan,
} from "@hu/types";

import { ApiRequestError } from "../../lib/api-client";

type PublicationDecision =
  | { readonly state: "eligible"; readonly token: string; readonly count: number }
  | {
      readonly state: "blocked" | "review" | "skipped";
      readonly reasons: readonly string[];
    };

export function preparedPublicationDecision(
  language: LocalizationLanguagePlan,
): PublicationDecision {
  const { catalog } = language;
  const writes = catalog.writeAvailability;
  switch (writes?.state) {
    case "activation_owned":
      return { state: "blocked", reasons: ["Activation owns the UI catalog. Refresh after it releases the catalog."] };
    case "activation_blocked":
      return { state: "blocked", reasons: ["The legacy activation gate blocks UI publication."] };
    case "unknown":
      return {
        state: "blocked",
        reasons: [writes.mode === "legacy"
          ? "Activation status is unavailable. Refresh before publishing."
          : "UI catalog write ownership could not be verified. Refresh before publishing."],
      };
    case "frozen":
      return { state: "blocked", reasons: ["UI catalog writes are frozen."] };
  }
  const prepared = catalog.preparedPublication;
  const alreadyPublished =
    prepared != null && prepared.alreadyPublishedCount === prepared.totalKeyCount;
  if (prepared?.blockers.length && !alreadyPublished) {
    return { state: "blocked", reasons: prepared.blockers };
  }
  if (prepared?.planToken && prepared.eligibleCount > 0 && prepared.blockers.length === 0) {
    return { state: "eligible", token: prepared.planToken, count: prepared.eligibleCount };
  }
  const issues = language.issues.filter(({ resource }) => resource === "ui_catalog");
  const blockers = issues.filter(
    ({ type, requiresDeployment }) =>
      requiresDeployment ||
      type === "source_unavailable" ||
      type === "published_catalog_missing" ||
      type === "published_catalog_unavailable",
  );
  if (blockers.length) {
    return { state: "blocked", reasons: blockers.map(({ reason }) => reason) };
  }
  if (!catalog.counts) {
    return { state: "blocked", reasons: ["Could not measure UI translation coverage."] };
  }
  if (
    (prepared?.reviewCount ?? 0) > 0 ||
    (prepared?.eligibleCount ?? 0) > 0 ||
    catalog.counts.missing +
      catalog.counts.stale +
      catalog.counts.unverified +
      catalog.counts.invalid >
      0
  ) {
    return {
      state: "review",
      reasons: [
        alreadyPublished
          ? "Prepared translations already published; other keys still need review."
          : "No verified publication plan for the remaining keys. Review UI translations.",
      ],
    };
  }
  return {
    state: "skipped",
    reasons: [
      catalog.publication === "canonical_source"
        ? "English source."
        : "No prepared publication needed.",
    ],
  };
}

export function summarizeLocalization(plan: LocalizationSynchronizationPlan) {
  const rows = plan.languages.map((language) => ({
    language,
    decision: preparedPublicationDecision(language),
  }));
  const summary = {
    rows,
    missing: 0,
    stale: 0,
    unverified: 0,
    invalid: 0,
    unmeasured: 0,
    eligible: 0,
    eligibleLocales: 0,
    blockedLocales: 0,
    reviewLocales: 0,
    activationAttention: 0,
    contentAttention: 0,
    needsFollowUp: false,
  };
  for (const { language, decision } of rows) {
    const { counts } = language.catalog;
    if (counts) {
      summary.missing += counts.missing;
      summary.stale += counts.stale;
      summary.unverified += counts.unverified;
      summary.invalid += counts.invalid;
    } else {
      summary.unmeasured += 1;
    }
    if (decision.state === "eligible") {
      summary.eligible += decision.count;
      summary.eligibleLocales += 1;
    } else if (decision.state === "blocked") {
      summary.blockedLocales += 1;
    } else if (decision.state === "review") {
      summary.reviewLocales += 1;
    }
    if (language.issues.some(({ resource }) => resource === "activation")) {
      summary.activationAttention += 1;
    }
    if (
      language.issues.some(({ resource }) => resource !== "ui_catalog" && resource !== "activation")
    ) {
      summary.contentAttention += 1;
    }
  }
  summary.needsFollowUp =
    plan.health !== "up_to_date" ||
    rows.length === 0 ||
    plan.parity.checkout === "mismatch" ||
    Boolean(plan.reviewUnavailable) ||
    (plan.reviewBatches?.some(({ state }) => state !== "completed") ?? false) ||
    summary.eligibleLocales +
      summary.blockedLocales +
      summary.reviewLocales +
      summary.activationAttention +
      summary.contentAttention >
      0;
  return summary;
}

type LocaleRunOutcome =
  | { readonly state: "queued" | "publishing" }
  | { readonly state: "published"; readonly publication: LocalizationPreparedPublicationResult }
  | {
      readonly state: "blocked" | "review" | "skipped" | "failed" | "conflict" | "not_attempted";
      readonly reasons: readonly string[];
    };

export type LocaleRunRow = LocaleRunOutcome & {
  readonly languageId: string;
  readonly locale: string;
  readonly englishName: string;
};

export type LocalizationRun = {
  readonly rows: readonly LocaleRunRow[];
  readonly phase: "publishing" | "refreshing" | "finished";
  readonly refreshed: boolean;
  readonly needsFollowUp: boolean;
  readonly completedKeys: number;
  readonly remainingApproved: number;
};

function failure(
  error: unknown,
): Extract<LocaleRunOutcome, { readonly reasons: readonly string[] }> {
  if (error instanceof ApiRequestError) {
    if (error.status === 409 || error.status === 404) {
      return {
        state: "conflict",
        reasons: [
          "The plan changed or was already applied. Check the latest status before retrying.",
        ],
      };
    }
    if (error.status === 401 || error.status === 403) {
      return { state: "failed", reasons: ["Administrator authorization is no longer available."] };
    }
    if (error.status === 400) {
      return {
        state: "failed",
        reasons: [
          "Publication was rejected by validation. Check the latest status before retrying.",
        ],
      };
    }
  }
  return {
    state: "failed",
    reasons: ["Publication could not be confirmed. Check the latest status before retrying."],
  };
}

function matchesPlannedPublication(
  language: LocalizationLanguagePlan,
  count: number,
  result: LocalizationPreparedPublicationResult,
) {
  const validResult =
    typeof result?.locale === "string" &&
    normalizeLanguageRegistryLocaleKey(result.locale) ===
      normalizeLanguageRegistryLocaleKey(language.locale) &&
    result.publishedKeyCount === count &&
    Number.isSafeInteger(result.previousRevision) &&
    result.previousRevision === language.catalog.publishedRevision &&
    result.publishedRevision === result.previousRevision + 1 &&
    result.translationProviderCalls === 0;
  if (!validResult) return false;

  const actual = result.operationCounts;
  if (actual === undefined) return true; // Older responses confirm only the total.
  if (!actual) return false;
  const operations = ["inserted", "confirmed", "replaced"] as const;
  const planned = language.catalog.preparedPublication?.operationCounts;
  return (
    operations.every((operation) => {
      const value = actual[operation];
      return Number.isSafeInteger(value) && value >= 0 && (!planned || planned[operation] === value);
    }) &&
    actual.inserted + actual.confirmed + actual.replaced === result.publishedKeyCount
  );
}

function remainingApproved(plan: LocalizationSynchronizationPlan, languageId?: string) {
  return plan.languages.reduce((total, language) => {
    if (languageId && language.languageId !== languageId) return total;
    const prepared = language.catalog.preparedPublication;
    return total + (prepared?.eligibleCount ?? 0) + (prepared?.remainingApprovedCount ?? 0);
  }, 0);
}

/** Continue through bounded approved batches. Only the server can authorize and commit a plan. */
export async function runPreparedLocalization(input: {
  readonly plan: LocalizationSynchronizationPlan;
  readonly languageId?: string;
  readonly publish: (
    languageId: string,
    token: string,
  ) => Promise<LocalizationPreparedPublicationResult>;
  readonly refresh: () => Promise<LocalizationSynchronizationPlan>;
  readonly onProgress: (run: LocalizationRun) => void;
  readonly shouldContinue: () => boolean;
}): Promise<LocalizationRun> {
  const selectedIds = new Set(
    input.plan.languages
      .filter((language) => !input.languageId || input.languageId === language.languageId)
      .map((language) => language.languageId),
  );
  const rows: LocaleRunRow[] = summarizeLocalization(input.plan).rows
    .filter(({ language }) => selectedIds.has(language.languageId))
    .map(({ language, decision }) => ({
      languageId: language.languageId,
      locale: language.locale,
      englishName: language.englishName,
      ...(decision.state === "eligible" ? { state: "queued" } : decision),
    }));
  let completedKeys = 0;
  let remaining = remainingApproved(input.plan, input.languageId);
  const emit = (
    phase: LocalizationRun["phase"],
    refreshed = false,
    needsFollowUp = true,
  ): LocalizationRun => {
    const snapshot = {
      rows: [...rows],
      phase,
      refreshed,
      needsFollowUp,
      completedKeys,
      remainingApproved: remaining,
    };
    if (input.shouldContinue()) input.onProgress(snapshot);
    return snapshot;
  };

  let currentPlan = input.plan;
  let authorizationLost = false;
  let interrupted = false;
  const maxCycles = 256;
  for (let cycle = 0; cycle < maxCycles; cycle += 1) {
    const selected = summarizeLocalization(currentPlan).rows.filter(({ language }) =>
      selectedIds.has(language.languageId),
    );
    emit("publishing");
    let publishedThisCycle = 0;
    for (const { language, decision } of selected) {
      const index = rows.findIndex((row) => row.languageId === language.languageId);
      if (index < 0) continue;
      if (decision.state !== "eligible") {
        if (cycle === 0 && rows[index]?.state !== "published") {
          rows[index] = { ...rows[index]!, ...decision };
        }
        continue;
      }
      if (authorizationLost || !input.shouldContinue()) {
        interrupted = true;
        rows[index] = {
          ...rows[index]!,
          state: "not_attempted",
          reasons: [
            authorizationLost
              ? "Administrator authorization is required to continue."
              : "The run was interrupted.",
          ],
        };
        continue;
      }
      rows[index] = { ...rows[index]!, state: "publishing" };
      emit("publishing");
      try {
        const publication = await input.publish(language.languageId, decision.token);
        if (!matchesPlannedPublication(language, decision.count, publication)) {
          throw new Error("Unconfirmed publication result");
        }
        completedKeys += publication.publishedKeyCount;
        publishedThisCycle += publication.publishedKeyCount;
        remaining = Math.max(0, remaining - publication.publishedKeyCount);
        rows[index] = { ...rows[index]!, state: "published", publication };
      } catch (error) {
        rows[index] = { ...rows[index]!, ...failure(error) };
        authorizationLost =
          error instanceof ApiRequestError && (error.status === 401 || error.status === 403);
      }
      emit("publishing");
    }
    if (!input.shouldContinue()) return emit("finished");
    emit("refreshing");
    try {
      currentPlan = await input.refresh();
    } catch {
      return emit("finished");
    }
    remaining = remainingApproved(currentPlan, input.languageId);
    const stillEligible = summarizeLocalization(currentPlan).rows.some(
      ({ language, decision }) => selectedIds.has(language.languageId) && decision.state === "eligible",
    );
    const blockedThisCycle = rows.some(
      ({ state }) => state === "failed" || state === "conflict" || state === "not_attempted",
    );
    // Newly discovered unreviewed work is follow-up, never auto-approved.
    if (!stillEligible || publishedThisCycle === 0 || blockedThisCycle || interrupted || authorizationLost) {
      const unresolved = rows.some(
        ({ state }) => state === "failed" || state === "conflict" || state === "not_attempted",
      );
      return emit("finished", true, unresolved || summarizeLocalization(currentPlan).needsFollowUp);
    }
    for (const [index, row] of rows.entries()) {
      const next = summarizeLocalization(currentPlan).rows.find(
        ({ language }) => language.languageId === row.languageId,
      );
      if (next?.decision.state === "eligible") {
        rows[index] = { ...row, state: "queued" };
      }
    }
  }
  return emit("finished", true, true);
}
