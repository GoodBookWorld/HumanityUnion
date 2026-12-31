import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  isLifecycleDiscoverableWebUiPath,
  normalizeLanguageRegistryLocaleKey,
  type LocalizationLanguagePlan,
  type LocalizationSynchronizationPlan,
  type WebUiMessagePackRecord,
  type WebUiMessageTree,
} from "@hu/types";

import { assistantLocalizationSourceFingerprint } from "./assistant-localization-scope.js";
import {
  loadPackagedWebUiCatalog,
  PACKAGED_WEB_UI_CATALOGS_DIR,
  resolvePackagedWebUiCatalog,
} from "./packaged-web-ui-catalog.js";
import { selectedTranslationProtectionError } from "./plan-selected-packaged-web-ui-updates.js";
import {
  compareWebUiCatalogParity,
  flattenWebUiCatalogLeaves,
  type WebUiCatalogParityReport,
} from "./web-ui-catalog-parity.js";
import { hashWebUiEnglishFlatMap } from "./web-ui-draft-builder.js";
import { isWebUiLeafStructurallyReusable, readWebUiMessagePath } from "./web-ui-leaf-reuse.js";

type CatalogBasis = LocalizationSynchronizationPlan["source"]["basis"];
const webMessagesDir = fileURLToPath(
  new URL("../../../../web/src/features/i18n/messages/", import.meta.url),
);

export function readPackagedCatalog(locale: string): {
  status: LocalizationLanguagePlan["catalog"]["packaged"];
  messages: WebUiMessageTree | null;
} {
  const resolved = resolvePackagedWebUiCatalog(locale);
  if (resolved.outcome === "absent") return { status: "missing", messages: null };
  const messages = resolved.outcome === "found" ? loadPackagedWebUiCatalog(locale) : null;
  return messages &&
    Object.keys(messages).length > 0 &&
    !Array.isArray(messages) &&
    typeof messages === "object"
    ? { status: "available", messages }
    : { status: "unavailable", messages: null };
}

export function prepareCatalogSource(messages: unknown, basis: CatalogBasis) {
  const flat = flattenWebUiCatalogLeaves(messages);
  const leaves = [...flat]
    .filter(([key]) => key && isLifecycleDiscoverableWebUiPath(key))
    .map(([key, english]) => ({
      key,
      english,
      fingerprint: assistantLocalizationSourceFingerprint(key, english),
    }));
  return {
    basis: leaves.length > 0 ? basis : ("unavailable" as const),
    revision: leaves.length > 0 ? hashWebUiEnglishFlatMap(Object.fromEntries(flat)) : null,
    leaves,
  };
}

/** Checkout parity is useful in development but says nothing about a separate WEB deployment. */
export function readCatalogInputs() {
  let parity: WebUiCatalogParityReport | null = null;
  let checkoutEnglish: unknown;
  if (existsSync(webMessagesDir)) {
    try {
      checkoutEnglish = JSON.parse(readFileSync(join(webMessagesDir, "en.json"), "utf8"));
    } catch {
      // Check the parity independently, including a missing English file.
    }
    try {
      parity = compareWebUiCatalogParity({
        webMessagesDir,
        packagedDir: PACKAGED_WEB_UI_CATALOGS_DIR,
      });
    } catch {
      // Malformed or unavailable checkout evidence is not a match.
    }
  }
  const englishPackage = readPackagedCatalog("en");
  const source = checkoutEnglish
    ? prepareCatalogSource(checkoutEnglish, "checkout_web_english")
    : prepareCatalogSource(englishPackage.messages, "api_packaged_english");
  return { source, parity, englishPackage };
}

type LeafClassification =
  "current" | "stale" | "unverified" | "invalid" | "missing" | "packagedCandidates";

export function missingBranchIsSafe(messages: WebUiMessageTree, key: string): boolean {
  const segments = key.split(".");
  // A scalar in a parent branch is an existing value, not a clean insertion.
  for (let index = 1; index < segments.length; index += 1) {
    const ancestor = readWebUiMessagePath(messages, segments.slice(0, index).join("."));
    if (ancestor === undefined) return true;
    if (ancestor == null || typeof ancestor !== "object" || Array.isArray(ancestor)) return false;
  }
  return true;
}

export function observeCatalogLeaves(input: {
  readonly source: ReturnType<typeof prepareCatalogSource>;
  readonly published: WebUiMessagePackRecord;
  readonly packaged: WebUiMessageTree | null;
  readonly canConsiderPackagedUpdates: boolean;
  readonly verifiedInsertions?: ReadonlySet<string>;
}) {
  const groups = {
    current: { count: 0, sample: [] as string[] },
    missing: { count: 0, sample: [] as string[] },
    stale: { count: 0, sample: [] as string[] },
    unverified: { count: 0, sample: [] as string[] },
    invalid: { count: 0, sample: [] as string[] },
    packagedCandidates: { count: 0, sample: [] as string[] },
    verifiedInsertions: { count: 0, sample: [] as string[] },
  };
  for (const { key, english, fingerprint } of input.source.leaves) {
    const value = readWebUiMessagePath(input.published.messages, key);
    const stored = input.published.sourceFingerprintsByPath?.[key];
    let group: LeafClassification | "verifiedInsertions";
    if (value === undefined && missingBranchIsSafe(input.published.messages, key)) {
      const prepared = input.canConsiderPackagedUpdates
        ? readWebUiMessagePath(input.packaged, key)
        : undefined;
      group = input.verifiedInsertions?.has(key)
        ? "verifiedInsertions"
        : typeof prepared === "string" &&
            prepared.trim() &&
            prepared !== english &&
            selectedTranslationProtectionError(key, null, prepared, english) == null &&
            isWebUiLeafStructurallyReusable(english, prepared)
          ? "packagedCandidates"
          : "missing";
    } else if (typeof value !== "string" || !value.trim()) {
      group = "invalid";
    } else if (
      typeof stored === "string" &&
      /^[a-f\d]{64}$/.test(stored) &&
      stored !== fingerprint
    ) {
      group = "stale";
    } else if (!isWebUiLeafStructurallyReusable(english, value)) {
      group = "invalid";
    } else {
      group = stored === fingerprint ? "current" : "unverified";
    }
    groups[group].count += 1;
    if (group !== "current" && groups[group].sample.length < 8) groups[group].sample.push(key);
  }
  return groups;
}

export function catalogParityDiscrepancies(
  parity: WebUiCatalogParityReport | null,
  locale: string,
) {
  const key = normalizeLanguageRegistryLocaleKey(locale);
  return (parity?.discrepancies ?? []).filter((item) => {
    const itemKey = normalizeLanguageRegistryLocaleKey(item.locale);
    return itemKey === key || itemKey === "en";
  });
}
