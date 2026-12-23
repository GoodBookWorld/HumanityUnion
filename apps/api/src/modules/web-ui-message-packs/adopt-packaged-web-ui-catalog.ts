/**
 * Step 15D.12.4 — Adopt a packaged locale WEB_UI catalog into canonical published authority.
 *
 * Universal for any Registry locale. No allowlist. Zero provider calls on success.
 * Packaged assets are adoption source material only — not a second runtime translation system.
 */

import type { WebUiMessagePackRecord, WebUiMessageTree } from "@hu/types";

import { assessWebUiMessageTreeReadiness } from "../language/language-localization-activation/assess-web-ui-catalog-readiness.js";
import {
  assertCompletePublicWebUiDraft,
  hashWebUiEnglishFlatMap,
  loadPublicWebUiEnglishCorpus,
} from "./web-ui-draft-builder.js";
import { loadPackagedWebUiCatalog, resolvePackagedWebUiCatalog } from "./packaged-web-ui-catalog.js";
import { WebUiMessagePackRevisionConflictError } from "./web-ui-message-pack.errors.js";
import {
  compareAndSetWebUiMessagePack,
  getWebUiMessagePackByLocale,
} from "./web-ui-message-pack.repository.js";
import { validateWebUiMessageTreeAgainstEnglish } from "./web-ui-message-pack.validate.js";

type ObservedPack = Pick<WebUiMessagePackRecord, "revision" | "sourceFingerprintsByPath"> | null;

export type AdoptPackagedWebUiCatalogDeps = {
  readonly loadPackagedWebUiCatalog?: (locale: string) => WebUiMessageTree | null;
  readonly includePaths?: readonly string[];
};

export type AdoptPackagedWebUiCatalogResult =
  | {
      readonly outcome: "adopted";
      readonly sourceHash: string;
      readonly publicDataReady: true;
      readonly participantDataReady: true;
    }
  | { readonly outcome: "absent" }
  | { readonly outcome: "conflict" }
  | { readonly outcome: "rejected"; readonly reason: string };

/**
 * Validate a packaged catalog against the current English ordinary corpus and,
 * when fully valid, publish it as the canonical WEB_UI pack for the locale.
 */
export async function tryAdoptPackagedWebUiCatalog(input: {
  readonly locale: string;
  readonly generation?: number;
  /** Reuse the activation readiness read, including when there was no pack. */
  readonly observedPack?: ObservedPack;
  readonly deps?: AdoptPackagedWebUiCatalogDeps;
}): Promise<AdoptPackagedWebUiCatalogResult> {
  const locale = input.locale.trim();
  if (!locale) {
    return { outcome: "absent" };
  }
  const observedPack =
    input.observedPack === undefined
      ? await getWebUiMessagePackByLocale(locale)
      : input.observedPack;

  // Prefer injected loader (tests). Default path surfaces collision diagnostics.
  if (input.deps?.loadPackagedWebUiCatalog) {
    const packaged = input.deps.loadPackagedWebUiCatalog(locale);
    if (packaged == null) {
      return { outcome: "absent" };
    }
    return adoptValidatedPackagedCatalog({
      locale,
      packaged,
      observedPack,
      generation: input.generation,
      includePaths: input.deps.includePaths,
    });
  }

  const resolved = resolvePackagedWebUiCatalog(locale);
  if (resolved.outcome === "collision") {
    return { outcome: "rejected", reason: resolved.detail };
  }
  if (resolved.outcome === "absent") {
    return { outcome: "absent" };
  }
  const packaged = loadPackagedWebUiCatalog(locale);
  if (packaged == null) {
    return { outcome: "absent" };
  }
  return adoptValidatedPackagedCatalog({
    locale,
    packaged,
    observedPack,
    generation: input.generation,
    includePaths: input.deps?.includePaths,
  });
}

async function adoptValidatedPackagedCatalog(input: {
  readonly locale: string;
  readonly packaged: WebUiMessageTree;
  readonly observedPack: ObservedPack;
  readonly generation?: number;
  readonly includePaths?: readonly string[];
}): Promise<AdoptPackagedWebUiCatalogResult> {
  const packaged = input.packaged;
  const { flat, requiredPaths } = loadPublicWebUiEnglishCorpus(input.includePaths);
  const sourceHash = hashWebUiEnglishFlatMap(flat);

  const validation = validateWebUiMessageTreeAgainstEnglish(packaged);
  if (
    validation.rejectedUnknownPaths.length > 0 ||
    validation.rejectedNonStringPaths.length > 0 ||
    validation.placeholderMismatchPaths.length > 0 ||
    validation.emptyPaths.length > 0
  ) {
    return {
      outcome: "rejected",
      reason: "Packaged WEB_UI catalog failed structural validation against English.",
    };
  }

  try {
    assertCompletePublicWebUiDraft({ messages: packaged, requiredPaths });
  } catch (error) {
    const message = error instanceof Error ? error.message : "incomplete";
    return {
      outcome: "rejected",
      reason: `Packaged WEB_UI catalog is incomplete or invalid: ${message}`,
    };
  }

  // Authoritative readiness: full Public + Participant unless test includePaths subset.
  if (input.includePaths) {
    const subset = assessWebUiMessageTreeReadiness({
      messages: packaged,
      requiredPaths,
    });
    if (subset.dataReady !== true) {
      return {
        outcome: "rejected",
        reason:
          "Packaged WEB_UI catalog is not Public+Participant READY under authoritative contracts.",
      };
    }
  } else {
    const publicReadiness = assessWebUiMessageTreeReadiness({
      messages: packaged,
      scope: "public",
    });
    const participantReadiness = assessWebUiMessageTreeReadiness({
      messages: packaged,
      scope: "participant",
    });
    if (publicReadiness.dataReady !== true || participantReadiness.dataReady !== true) {
      return {
        outcome: "rejected",
        reason:
          "Packaged WEB_UI catalog is not Public+Participant READY under authoritative contracts.",
      };
    }
  }

  const generation = input.generation ?? 0;
  try {
    await compareAndSetWebUiMessagePack({
      locale: input.locale,
      expectedRevision: input.observedPack?.revision ?? null,
      expectedSourceFingerprintsByPath: input.observedPack?.sourceFingerprintsByPath ?? null,
      messages: packaged,
      status: "published",
      sourceNote: `Language activation packaged catalog adoption; generation ${generation}; sourceHash=${sourceHash}`,
    });
  } catch (error) {
    if (error instanceof WebUiMessagePackRevisionConflictError) {
      return { outcome: "conflict" };
    }
    throw error;
  }

  return {
    outcome: "adopted",
    sourceHash,
    publicDataReady: true,
    participantDataReady: true,
  };
}
