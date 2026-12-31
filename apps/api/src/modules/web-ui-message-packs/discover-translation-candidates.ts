import { isLifecycleDiscoverableWebUiPath } from "@hu/types";

import { selectedTranslationProtectionError } from "./plan-selected-packaged-web-ui-updates.js";
import type { TranslationReviewCandidate } from "./translation-review-evidence.js";
import { hasCompatibleReviewStructure } from "./translation-review-structure.js";

export function isSafeTranslationCatalogPath(path: string): boolean {
  return (
    path.length <= 512 &&
    path
      .split(".")
      .every(
        (part) =>
          part &&
          !/[^A-Za-z0-9_-]/.test(part) &&
          part !== "prototype" &&
          !Object.hasOwn(Object.prototype, part),
      )
  );
}

/**
 * Inspect own nested data without resolving a literal dotted alias. A string,
 * array, or other non-catalog ancestor blocks insertion rather than looking missing.
 */
export function inspectTranslationCatalogPath(
  tree: unknown,
  path: string,
): { kind: "present"; value: unknown } | { kind: "missing" | "blocked" | "ambiguous" } {
  if (!isSafeTranslationCatalogPath(path)) return { kind: "blocked" };
  let node: unknown = tree;
  const parts = path.split(".");
  for (const [index, part] of parts.entries()) {
    if (node == null || typeof node !== "object" || Array.isArray(node)) {
      return { kind: "blocked" };
    }
    for (let end = index + 2; end <= parts.length; end += 1) {
      if (Object.hasOwn(node, parts.slice(index, end).join("."))) {
        return { kind: "ambiguous" };
      }
    }
    const property = Object.getOwnPropertyDescriptor(node, part);
    if (!property) return { kind: "missing" };
    if (!Object.hasOwn(property, "value")) return { kind: "blocked" };
    node = property.value as unknown;
  }
  return { kind: "present", value: node };
}

/**
 * Bind proposed wording to the exact published state. This prepares unsigned
 * review only; callers decide whether a path has changed enough to propose it.
 */
export function prepareTranslationReviewCandidate({
  locale,
  path,
  source,
  previousSource,
  published,
  target,
  allowLanguageNeutral = false,
}: {
  locale: string;
  path: string;
  source: string;
  previousSource?: string;
  published: unknown;
  target: unknown;
  /** Runtime Localization Center discovery may propose identical packaged wording for explicit review. */
  allowLanguageNeutral?: boolean;
}): { candidate: TranslationReviewCandidate | null; reason: string | null } {
  const reject = (reason: string) => ({ candidate: null, reason });
  if (!isSafeTranslationCatalogPath(path)) return reject("unsafe path");
  if (!isLifecycleDiscoverableWebUiPath(path))
    return reject("path is outside WEB_UI localization lifecycle coverage");
  if (
    !source.trim() ||
    previousSource?.trim() === "" ||
    typeof target !== "string" ||
    !target.trim()
  ) {
    return reject("blank current/previous English or missing/blank packaged target");
  }
  const normalizedTarget = target.trim().normalize();
  const copiesEnglish =
    normalizedTarget === source.trim().normalize() ||
    normalizedTarget === previousSource?.trim().normalize();
  if (copiesEnglish && !allowLanguageNeutral) {
    return reject("packaged target copies current or previous English");
  }
  if (allowLanguageNeutral && copiesEnglish && normalizedTarget !== source.trim().normalize()) {
    return reject("language-neutral wording must match the current English source");
  }

  const live = inspectTranslationCatalogPath(published, path);
  let expectedTarget: string | null;
  if (live.kind === "missing") {
    expectedTarget = null;
  } else if (live.kind === "present" && typeof live.value === "string") {
    expectedTarget = live.value;
  } else {
    return reject("published value or ancestor is not a safe string path");
  }
  const protection = selectedTranslationProtectionError(path, expectedTarget, target, source);
  if (protection) return reject(protection);
  if (!hasCompatibleReviewStructure(source, target)) {
    return reject(
      "packaged target fails WEB_UI review structure (ICU, placeholders, rich text, routes, or markers)",
    );
  }
  if (
    [source, previousSource, expectedTarget, target].some((value) => (value?.length ?? 0) > 8_192)
  ) {
    return reject("text exceeds the review manifest length limit");
  }

  return {
    candidate: {
      locale,
      path,
      operation:
        expectedTarget === null ? "insert" : expectedTarget === target ? "confirm" : "replace",
      source,
      ...(previousSource !== source && previousSource !== undefined ? { previousSource } : {}),
      expectedTarget,
      target,
      ...(copiesEnglish ? { languageNeutral: true as const } : {}),
    },
    reason: null,
  };
}
