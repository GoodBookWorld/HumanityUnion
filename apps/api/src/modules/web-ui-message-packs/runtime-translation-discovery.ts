import {
  normalizeLanguageRegistryLocaleKey,
  type LocalizationRuntimeDiscoveryCounts,
  type WebUiMessagePackRecord,
} from "@hu/types";

import { assistantLocalizationSourceFingerprint } from "./assistant-localization-scope.js";
import {
  inspectTranslationCatalogPath,
  isSafeTranslationCatalogPath,
  prepareTranslationReviewCandidate,
} from "./discover-translation-candidates.js";
import {
  hasCompatibleReviewStructure,
  observeLocaleTranslationReview,
  translationReviewDigest,
  type LocaleTranslationReviewInput,
  type ObservedTranslationReview,
  type TranslationReviewContext,
} from "./plan-translation-review.js";
import { selectedTranslationProtectionError } from "./plan-selected-packaged-web-ui-updates.js";
import {
  parseTranslationReviewEvidence,
  readRuntimeTranslationReviewApprovals,
  type TranslationReviewCandidate,
  type TranslationReviewEvidenceBatch,
} from "./translation-review-evidence.js";
import { fingerprintWebUiEnglishLeaf } from "./web-ui-draft-builder.js";
import { catalogParityDiscrepancies } from "./observe-web-ui-synchronization.js";
import type { WebUiDiscoveryBaseline } from "./web-ui-discovery-baseline.js";
import {
  WEB_UI_PREPARATION_VALIDATION_VERSION,
  type WebUiMissingPreparation,
  type WebUiPreparedOutput,
} from "./web-ui-preparation-contract.js";

/** Undefined packaged fingerprint means unknown history; null means observed absence. */
export interface RuntimeDiscoveryHistory {
  readonly previousSource: (path: string, current: string, staleStamp?: string) => string | undefined;
  readonly previousPackagedFingerprint: (locale: string, path: string, current: string | null, live: string | null) => string | null | undefined;
}

export function runtimeDiscoveryHistory(baseline: WebUiDiscoveryBaseline): RuntimeDiscoveryHistory {
  const versions = baseline.previousVersions.length > 0
    ? baseline.previousVersions : baseline.initialAnchor ? [baseline.initialAnchor] : [];
  return {
    previousSource: (path, current, staleStamp) => {
      const recent = versions.map(({ englishByPath }) => Object.hasOwn(englishByPath, path) ? englishByPath[path] : undefined);
      if (staleStamp) {
        return recent.find((value) => value !== undefined &&
          assistantLocalizationSourceFingerprint(path, value) === staleStamp);
      }
      const changed = recent.findIndex((value) => value !== current);
      return changed < 0 ? recent[0] : recent[changed];
    },
    previousPackagedFingerprint: (locale, path, current, live) => {
      const key = normalizeLanguageRegistryLocaleKey(locale);
      const recent = versions.map(({ targetFingerprintsByLocale }) => {
        const catalog = Object.hasOwn(targetFingerprintsByLocale, key) ? targetFingerprintsByLocale[key] : undefined;
        return catalog && Object.hasOwn(catalog, path) ? catalog[path]! : null;
      });
      if (live !== null && live !== current && recent.includes(live)) return live;
      const changed = recent.findIndex((value) => value !== current);
      return changed < 0 ? recent[0] : recent[changed];
    },
  };
}

export function emptyRuntimeDiscoveryCounts(): Record<keyof LocalizationRuntimeDiscoveryCounts, number> {
  return { ready: 0, confirm: 0, replace: 0, packaged: 0, languageNeutral: 0, needsPreparation: 0, blocked: 0, historical: 0 };
}

/** Review and publication stay bounded; discovery now surfaces the complete eligible set. */
export const WEB_UI_REVIEW_GROUP_LIMIT = 40;
const noWrites = "Reviewing records the exact wording; Synchronize all languages applies approved work separately.";

function prepareGroups(
  pack: WebUiMessagePackRecord,
  candidates: readonly TranslationReviewCandidate[],
  generated = false,
  languageNeutral = false,
) {
  const runtimeSnapshot = { packId: pack.packId, revision: pack.revision, updatedAt: pack.updatedAt };
  const titles = { insert: "Packaged translations for missing keys", confirm: "Confirm existing wording", replace: "Review changed wording" };
  const batches = (["insert", "confirm", "replace"] as const).flatMap((operation) => {
    const entries = candidates.filter((row) => row.operation === operation);
    return Array.from({ length: Math.ceil(entries.length / WEB_UI_REVIEW_GROUP_LIMIT) }, (_, i) => {
      const selected = entries.slice(i * WEB_UI_REVIEW_GROUP_LIMIT, (i + 1) * WEB_UI_REVIEW_GROUP_LIMIT);
      return {
        id: `runtime-${translationReviewDigest([pack.locale, runtimeSnapshot, selected])}`,
        title: `${generated ? "Gemini preparation — review wording" : languageNeutral ? "Language-neutral packaged values" : titles[operation]} — ${pack.locale}`,
        reviewNote: noWrites,
        runtimeSnapshot,
        entries: selected,
      };
    });
  });
  // Parse one bounded group at a time so a large localization update is not
  // rejected by the static-manifest batch and total-entry caps.
  return batches.map((batch) => {
    const [parsed] = parseTranslationReviewEvidence({ schemaVersion: 1, batches: [batch] });
    if (!parsed) throw new Error("Runtime translation review group could not be prepared.");
    return parsed;
  });
}

export function discoverRuntimeTranslationReviews(
  input: LocaleTranslationReviewInput,
  history: RuntimeDiscoveryHistory,
  owned: readonly ObservedTranslationReview[],
  readyPaths: ReadonlySet<string> = new Set(),
  outputs: readonly WebUiPreparedOutput[] = [],
): {
  counts: LocalizationRuntimeDiscoveryCounts;
  batches: readonly TranslationReviewEvidenceBatch[];
  missing: readonly WebUiMissingPreparation[];
} {
  const { catalogs, published, packaged, locale, activation } = input;
  const counts = emptyRuntimeDiscoveryCounts();
  const candidates: TranslationReviewCandidate[] = [];
  const languageNeutral: TranslationReviewCandidate[] = [];
  const generated: TranslationReviewCandidate[] = [];
  const missing: WebUiMissingPreparation[] = [];
  const preparedByPath = new Map(outputs
    .filter((row) => row.locale === locale && row.validationVersion === WEB_UI_PREPARATION_VALIDATION_VERSION)
    .map((row) => [JSON.stringify([row.path, row.source]), row]));
  const ownersByPath = new Map<string, ObservedTranslationReview[]>();
  for (const observation of owned) {
    const path = observation.entry.path;
    const others = ownersByPath.get(path);
    if (others) others.push(observation);
    else ownersByPath.set(path, [observation]);
  }
  const unresolvedActivation = activation !== null && activation !== "completed";
  const usablePack = published?.status === "published" &&
    Number.isSafeInteger(published.revision) && published.revision > 0;
  const parityBlocked = catalogParityDiscrepancies(catalogs.parity, locale).length > 0 ||
    (catalogs.source.basis === "checkout_web_english" && !catalogs.parity);

  for (const { key: path, english: source, fingerprint } of catalogs.source.leaves) {
    if (readyPaths.has(path)) continue;
    const publishedLeaf = inspectTranslationCatalogPath(published?.messages ?? {}, path);
    const packagedLeaf = inspectTranslationCatalogPath(packaged ?? {}, path);
    const live = publishedLeaf.kind === "present" && typeof publishedLeaf.value === "string" ? publishedLeaf.value : null;
    const packageTarget = packagedLeaf.kind === "present" && typeof packagedLeaf.value === "string" ? packagedLeaf.value : null;
    const packagedFingerprint = packageTarget === null ? null : fingerprintWebUiEnglishLeaf(packageTarget);
    const liveFingerprint = live === null ? null : fingerprintWebUiEnglishLeaf(live);
    const priorPackagedFingerprint = history.previousPackagedFingerprint(locale, path, packagedFingerprint, liveFingerprint);
    const packageChanged = priorPackagedFingerprint !== undefined && packagedFingerprint !== priorPackagedFingerprint;
    const stored = published?.sourceFingerprintsByPath?.[path];
    const hasStamp = typeof stored === "string" && /^[a-f0-9]{64}$/.test(stored);
    const staleStamp = hasStamp && stored !== fingerprint ? stored : undefined;
    const previousSource = history.previousSource(path, source, staleStamp);
    const sourceChanged = Boolean(staleStamp) || previousSource !== source;
    const owner = ownersByPath.get(path)?.find(({ entry }) => entry.source === source && (
      entry.state === "review" || entry.state === "approved" ||
      (entry.state === "blocked" && activation !== null && activation !== "completed")
    ));
    if (owner?.entry.state === "approved") continue; // ready is supplied by the existing executor.
    if (owner?.entry.state === "review") {
      counts[owner.entry.languageNeutral ? "languageNeutral" : owner.entry.operation === "insert" ? "packaged" : owner.entry.operation]++;
      continue;
    }
    if (owner?.entry.state === "blocked") {
      counts.blocked++;
      continue;
    }
    if (live !== null && !sourceChanged && !packageChanged) {
      if (!live.trim()) counts.blocked++;
      else if (!hasStamp) counts.historical++;
      continue;
    }
    // Missing is an absent leaf with an unambiguous object branch, not a blank/invalid value.
    if ((live === null && publishedLeaf.kind !== "missing") ||
        (live !== null && !live.trim()) ||
        (packageTarget === null && packagedLeaf.kind !== "missing") ||
        !isSafeTranslationCatalogPath(path) ||
        selectedTranslationProtectionError(path, live, source, source) !== null ||
        !usablePack || unresolvedActivation || parityBlocked ||
        !hasCompatibleReviewStructure(source, source)) {
      counts.blocked++;
      continue;
    }
    if (live !== null && stored === fingerprint &&
        (!packageChanged || live === packageTarget)) continue;

    if (live === null) {
      const pack = published!;
      const candidate = (target: unknown, allowLanguageNeutral = false) => prepareTranslationReviewCandidate({
        locale, path, source, previousSource, published: pack.messages, target, allowLanguageNeutral,
      }).candidate;
      const packagedCandidate = candidate(packageTarget, true);
      if (packagedCandidate?.languageNeutral) {
        counts.languageNeutral++;
        languageNeutral.push({ ...packagedCandidate, packagedFingerprint });
        continue;
      }
      if (packagedCandidate) {
        counts.packaged++;
        candidates.push({ ...packagedCandidate, packagedFingerprint });
        continue;
      }
      const reviewedSource = inspectTranslationCatalogPath(catalogs.englishPackage.messages, path);
      if (reviewedSource.kind !== "present" || reviewedSource.value !== source || !source.trim()) {
        counts.blocked++;
        continue;
      }
      const output = preparedByPath.get(JSON.stringify([path, source]));
      const generatedCandidate = output && candidate(output.target);
      if (generatedCandidate) {
        generated.push({ ...generatedCandidate, packagedFingerprint });
        continue;
      }
      if (ownersByPath.get(path)?.some(({ entry }) =>
        entry.operation === "insert" && entry.source === source && entry.validation === "passed",
      )) {
        counts.blocked++;
        continue;
      }
      counts.needsPreparation++;
      // Larger strings remain visible for diagnostics but are outside the pilot.
      if (Buffer.byteLength(source, "utf8") <= 1_024 && stored === undefined) {
        missing.push({
          locale, path, source, sourceFingerprint: fingerprint, packagedFingerprint,
          snapshot: { packId: pack.packId, revision: pack.revision, updatedAt: pack.updatedAt },
        });
      }
      continue;
    }

    // Only propose replacing an existing target when it matches the previously
    // observed packaged value and carries source evidence. Preserve unknown or
    // locally corrected wording; a changed English source can still prompt a
    // review of that exact unchanged wording.
    const priorPackageMatchesLive = live !== null &&
      typeof priorPackagedFingerprint === "string" &&
      liveFingerprint === priorPackagedFingerprint;
    const proposeReplacement = packageChanged && packageTarget !== null && packageTarget !== live &&
      priorPackageMatchesLive && hasStamp;
    const target = proposeReplacement ? packageTarget : sourceChanged && stored !== fingerprint ? live : null;
    if (target === null) {
      if (packageChanged && live !== packageTarget) counts.blocked++;
      else if (!hasStamp) counts.historical++;
      continue;
    }
    const result = prepareTranslationReviewCandidate({
      locale, path, source, previousSource, published: published!.messages, target, allowLanguageNeutral: true,
    });
    if (!result.candidate) {
      counts.blocked++;
      continue;
    }
    const entry = { ...result.candidate, packagedFingerprint };
    if (entry.languageNeutral) {
      counts.languageNeutral++;
      languageNeutral.push(entry);
      continue;
    }
    counts[entry.operation === "insert" ? "packaged" : entry.operation]++;
    candidates.push(entry);
  }
  return {
    counts,
    missing,
    batches: usablePack ? [
      ...prepareGroups(published, candidates),
      ...prepareGroups(published, languageNeutral, false, true),
      ...prepareGroups(published, generated, true),
    ] : [],
  };
}

/**
 * Persisted evidence is read only for the current/previous revision. Legacy
 * manifest evidence retains priority if two releases expose the same live key.
 */
export async function mergeFrozenRuntimeReviews(
  context: TranslationReviewContext,
  input: LocaleTranslationReviewInput,
  staticOwners: readonly ObservedTranslationReview[],
  load = readRuntimeTranslationReviewApprovals,
): Promise<TranslationReviewContext> {
  if (!input.published) return context;
  const sources = new Map(input.catalogs.source.leaves.map(({ key, english }) => [key, english]));
  const reserved = new Set(staticOwners
    .filter(({ entry }) => sources.get(entry.path) === entry.source &&
      (entry.state === "review" || entry.state === "approved"))
    .map(({ entry }) => entry.path));
  const stored = [...await load(input.published)].sort((a, b) =>
    a.approval.approvedAt.localeCompare(b.approval.approvedAt) ||
    a.batch.evidenceDigest.localeCompare(b.batch.evidenceDigest),
  );
  const batches = [...context.batches];
  const approvals = new Map(context.approvals);
  for (const { batch, approval } of stored) {
    if (batch.entries.some(({ path }) => reserved.has(path))) continue;
    batches.push(batch);
    approvals.set(batch.evidenceDigest, approval);
    const observed = observeLocaleTranslationReview({ batches: [batch], approvals }, input);
    if (observed.some(({ entry }) => entry.state === "approved")) {
      for (const { path } of batch.entries) reserved.add(path);
    }
  }
  return { ...context, batches, approvals };
}
