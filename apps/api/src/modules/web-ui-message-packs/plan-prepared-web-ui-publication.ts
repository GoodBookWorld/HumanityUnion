import { createHash } from "node:crypto";
import {
  normalizeLanguageRegistryLocaleKey,
  type LanguageActivationJobStatus,
  type LocalizationPreparedPublicationPlan,
  type WebUiMessagePackRecord,
  type WebUiMessageTree,
} from "@hu/types";

import {
  catalogParityDiscrepancies,
  missingBranchIsSafe,
  type readCatalogInputs,
} from "./observe-web-ui-synchronization.js";
import { selectedTranslationProtectionError } from "./plan-selected-packaged-web-ui-updates.js";
import { preparedWebUiPublicationEvidence as evidence } from "./prepared-web-ui-publication-evidence.js";
import { hashWebUiEnglishFlatMap } from "./web-ui-draft-builder.js";
import { isWebUiLeafStructurallyReusable, readWebUiMessagePath } from "./web-ui-leaf-reuse.js";

const preparedPaths = new Set<string>(evidence.paths);
const targetLocaleByKey = new Map(
  (Object.keys(evidence.digests) as (keyof typeof evidence.digests)[])
    .filter((locale) => locale !== "en")
    .map((locale) => [normalizeLanguageRegistryLocaleKey(locale), locale] as const),
);

function digest(values: WebUiMessageTree | null): string | null {
  const entries: [string, string][] = [];
  for (const path of evidence.paths) {
    const value = readWebUiMessagePath(values, path);
    if (typeof value !== "string") return null;
    entries.push([path, value]);
  }
  return hashWebUiEnglishFlatMap(Object.fromEntries(entries));
}

export function planPreparedWebUiPublication(input: {
  readonly languageId: string;
  readonly locale: string;
  readonly catalogs: ReturnType<typeof readCatalogInputs>;
  readonly packaged: WebUiMessageTree | null;
  readonly published: WebUiMessagePackRecord | null;
  readonly activation: LanguageActivationJobStatus | "unavailable" | null;
  readonly writeBlockedReason?: string;
}) {
  const { catalogs, packaged, published } = input;
  const localeKey = normalizeLanguageRegistryLocaleKey(input.locale);
  const targetLocale = targetLocaleByKey.get(localeKey);
  if (!targetLocale) return null;

  const blockers: string[] = [];
  const sources = catalogs.source.leaves.filter(({ key }) => preparedPaths.has(key));
  const english = new Map(sources.map((leaf) => [leaf.key, leaf]));
  if (
    catalogParityDiscrepancies(catalogs.parity, input.locale).length > 0 ||
    (catalogs.source.basis === "checkout_web_english" && !catalogs.parity)
  ) {
    blockers.push(
      "WEB and API catalogs could not be reconciled in this checkout. Check release parity.",
    );
  }
  if (
    !catalogs.source.revision ||
    sources.length !== evidence.paths.length ||
    hashWebUiEnglishFlatMap(
      Object.fromEntries(sources.map(({ key, english }) => [key, english])),
    ) !== evidence.digests.en ||
    digest(catalogs.englishPackage.messages) !== evidence.digests.en
  ) {
    blockers.push("The current English source does not match the verified 03B keys and values.");
  }
  if (
    digest(packaged) !== evidence.digests[targetLocale] ||
    sources.some(({ key, english }) => {
      const target = readWebUiMessagePath(packaged, key);
      return (
        typeof target !== "string" ||
        !target.trim() ||
        target === english ||
        !isWebUiLeafStructurallyReusable(english, target) ||
        selectedTranslationProtectionError(key, null, target, english) != null
      );
    })
  ) {
    blockers.push(
      "The packaged translations are unavailable or no longer match the validated 03B batch.",
    );
  }
  const evidenceMatches = blockers.length === 0;
  if (
    !published ||
    published.status !== "published" ||
    normalizeLanguageRegistryLocaleKey(published.locale) !== localeKey ||
    !Number.isSafeInteger(published.revision) ||
    published.revision < 1
  ) {
    blockers.push("An existing published pack with a usable revision is required.");
  }
  if (input.activation !== null && input.activation !== "completed") {
    blockers.push(
      input.writeBlockedReason ?? (input.activation === "unavailable"
        ? "Activation status is unavailable. Check again before publishing."
        : "An unresolved language activation may also write this catalog. Check Activation diagnostics first."),
    );
  }

  const insertions: { path: string; value: string; fingerprint: string }[] = [];
  const alreadyPublishedPaths: string[] = [];
  let reviewCount = evidence.paths.length;
  let alreadyPublishedCount = 0;
  if (published && evidenceMatches) {
    for (const path of evidence.paths) {
      const leaf = english.get(path);
      const target = readWebUiMessagePath(packaged, path);
      const existing = readWebUiMessagePath(published.messages, path);
      if (typeof target !== "string" || !leaf) continue;
      if (existing === target) {
        alreadyPublishedCount += 1;
        alreadyPublishedPaths.push(path);
        reviewCount -= 1;
      } else if (
        blockers.length === 0 &&
        existing === undefined &&
        missingBranchIsSafe(published.messages, path)
      ) {
        insertions.push({ path, value: target, fingerprint: leaf.fingerprint });
        reviewCount -= 1;
      }
    }
  }

  // The token binds what the admin saw to the live pack and immutable evidence.
  // It is not a credential: the executor authorizes and recomputes the plan.
  const planToken =
    published && insertions.length > 0
      ? createHash("sha256")
          .update(
            JSON.stringify([
              evidence.revision,
              input.languageId,
              localeKey,
              catalogs.source.revision,
              published.revision,
              published.updatedAt,
              hashWebUiEnglishFlatMap(published.sourceFingerprintsByPath ?? {}),
              insertions,
            ]),
          )
          .digest("hex")
      : null;
  const plan: LocalizationPreparedPublicationPlan = {
    evidenceRevision: evidence.revision,
    eligibleCount: insertions.length,
    reviewCount,
    alreadyPublishedCount,
    totalKeyCount: evidence.paths.length,
    blockers,
    planToken,
    translationProviderCalls: 0,
  };
  return { plan, insertions, alreadyPublishedPaths };
}
