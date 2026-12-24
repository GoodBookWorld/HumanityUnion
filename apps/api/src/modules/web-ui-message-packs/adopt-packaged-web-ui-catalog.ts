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
  unflattenWebUiMessageMap,
  WebUiDraftBuilderError,
} from "./web-ui-draft-builder.js";
import { loadPackagedWebUiCatalog, resolvePackagedWebUiCatalog } from "./packaged-web-ui-catalog.js";
import { getWebUiCatalogWriteMode, requireWebUiActivationCatalogOwner } from "./web-ui-catalog-write-guard.js";
import { WebUiMessagePackRevisionConflictError } from "./web-ui-message-pack.errors.js";
import {
  compareAndSetWebUiMessagePack,
  getWebUiMessagePackByLocale,
} from "./web-ui-message-pack.repository.js";
import {
  readWebUiStringLeaf,
  validateWebUiMessageTreeAgainstEnglish,
} from "./web-ui-message-pack.validate.js";

type ObservedPack = WebUiMessagePackRecord | null;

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
  if (getWebUiCatalogWriteMode() !== "legacy") {
    return { outcome: "rejected", reason: "Packaged WEB_UI adoption requires an activation tick." };
  }
  return tryAdoptPackagedWebUiCatalogInTick({ ...input, guarded: false });
}

/** In guarded mode this must be called with the tick's owned pack observation. */
export async function tryAdoptPackagedWebUiCatalogInTick(input: {
  readonly locale: string;
  readonly generation?: number;
  readonly observedPack?: ObservedPack;
  readonly guarded: boolean;
  readonly deps?: AdoptPackagedWebUiCatalogDeps;
}): Promise<AdoptPackagedWebUiCatalogResult> {
  requireWebUiActivationCatalogOwner(input.locale);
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
      guarded: input.guarded,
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
    guarded: input.guarded,
  });
}

function addMissingActivationLeaf(
  tree: WebUiMessageTree,
  segments: readonly string[],
  index: number,
  value: string,
): WebUiMessageTree {
  const key = segments[index]!;
  const hasKey = Object.hasOwn(tree, key);
  if (index === segments.length - 1) {
    return hasKey ? tree : { ...tree, [key]: value };
  }
  const branch = hasKey ? tree[key] : {};
  if (branch == null || typeof branch !== "object" || Array.isArray(branch)) {
    return tree;
  }
  const next = addMissingActivationLeaf(branch, segments, index + 1, value);
  return next === branch ? tree : { ...tree, [key]: next };
}

/** Add required leaves only. Preserve the observed tree, including empty branches. */
export function mergeMissingWebUiActivationLeaves(input: {
  readonly existing: WebUiMessagePackRecord;
  readonly candidate: WebUiMessageTree;
  readonly requiredPaths: readonly string[];
}): { readonly messages: WebUiMessageTree; readonly addedPaths: readonly string[] } {
  if (input.existing.status !== "published") {
    throw new WebUiDraftBuilderError("WEB_UI activation cannot publish an existing draft.");
  }
  let messages = input.existing.messages;
  const addedPaths: string[] = [];
  for (const path of input.requiredPaths) {
    const value = readWebUiStringLeaf(input.candidate, path);
    if (value === undefined) {
      continue;
    }
    const next = addMissingActivationLeaf(messages, path.split("."), 0, value);
    if (next !== messages) {
      addedPaths.push(path);
      messages = next;
    }
  }
  try {
    const requiredMessages = unflattenWebUiMessageMap(Object.fromEntries(
      input.requiredPaths.map((path) => [path, readWebUiStringLeaf(messages, path) ?? ""]),
    ));
    assertCompletePublicWebUiDraft({ messages: requiredMessages, requiredPaths: input.requiredPaths });
  } catch (error) {
    if (!(error instanceof WebUiDraftBuilderError)) throw error;
    throw new WebUiDraftBuilderError(
      "WEB_UI activation cannot make the existing catalog ready without changing stored values.",
    );
  }
  return { messages, addedPaths };
}

async function adoptValidatedPackagedCatalog(input: {
  readonly locale: string;
  readonly packaged: WebUiMessageTree;
  readonly observedPack: ObservedPack;
  readonly generation?: number;
  readonly includePaths?: readonly string[];
  readonly guarded: boolean;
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
  const existing = input.guarded ? input.observedPack : null;
  try {
    const merge = existing
      ? mergeMissingWebUiActivationLeaves({ existing, candidate: packaged, requiredPaths })
      : null;
    if (merge && merge.addedPaths.length === 0) {
      return { outcome: "absent" };
    }
    await compareAndSetWebUiMessagePack({
      locale: input.locale,
      expectedRevision: input.observedPack?.revision ?? null,
      expectedSourceFingerprintsByPath: input.observedPack?.sourceFingerprintsByPath ?? null,
      messages: merge?.messages ?? packaged,
      status: "published",
      ...(existing
        ? {
            preserveExistingPublishedLeaves: true,
            sourceNote: existing.sourceNote,
            updatedByParticipantId: existing.updatedByParticipantId,
          }
        : {
            sourceNote: `Language activation packaged catalog adoption; generation ${generation}; sourceHash=${sourceHash}`,
          }),
    });
  } catch (error) {
    if (error instanceof WebUiMessagePackRevisionConflictError) {
      return { outcome: "conflict" };
    }
    if (error instanceof WebUiDraftBuilderError) {
      return { outcome: "rejected", reason: error.message };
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
