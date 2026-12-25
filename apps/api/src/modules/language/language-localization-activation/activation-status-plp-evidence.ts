import { createHash } from "node:crypto";

import {
  DEFAULT_PLATFORM_LANGUAGE,
  LANGUAGE_ACTIVATION_PLP_OWNED_MEDIA_ENTITY_TYPES,
  isAuthoritativeMachineLocalizedPlpEntityType,
  normalizeLanguageRegistryLocaleKey,
} from "@hu/types";
import type { ClientSession } from "mongodb";

import {
  PLP_NON_MEDIA_SOURCE_SCOPE,
  hasActiveWorkForPlpSources,
  inspectActivationPlpSource,
  listActivationPlpSources,
} from "../localization-content-status-plp.js";
import type { ContentStatusIdentity } from "../localization-content-status.types.js";

const SOURCE_PAGE_SIZE = 25;
const MAX_SOURCES = 250;
// Cap cursor traversal even when excluded candidates produce short/empty pages.
const MAX_SOURCE_PAGES = 12;
const INSPECT_CONCURRENCY = 8;

export type ActivationPlpEvidence = {
  state: "complete" | "gap" | "active" | "insufficient";
  basis: string;
  reason: string;
  required: readonly ContentStatusIdentity[];
};

const hasText = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;
const identityKey = ({ kind, sourceId }: ContentStatusIdentity) => JSON.stringify([kind, sourceId]);

/** Uncached read of the five Media families in the activation ownership contract. */
export async function readActivationPlpEvidence(locale: string, session?: ClientSession): Promise<ActivationPlpEvidence> {
  const localeKey = normalizeLanguageRegistryLocaleKey(locale);
  const deadline = performance.now() + 8_000;
  const identities = new Map<string, ContentStatusIdentity>();
  const measured = new Map<string, Awaited<ReturnType<typeof inspectActivationPlpSource>>>();
  const result = (
    state: ActivationPlpEvidence["state"],
    reason: string,
  ): ActivationPlpEvidence => ({
    state,
    reason,
    required: [...identities.values()],
    basis: createHash("sha256")
      .update(
        JSON.stringify([
          "activation-plp-evidence/v1",
          localeKey,
          LANGUAGE_ACTIVATION_PLP_OWNED_MEDIA_ENTITY_TYPES,
          [...identities.keys()].sort().map((key) => {
            const row = measured.get(key);
            return [
              key,
              row?.state ?? null,
              row?.version ?? null,
              row?.schemaVersion ?? null,
              row?.published ?? null,
              row?.reason ?? null,
            ];
          }),
          state,
          reason,
        ]),
      )
      .digest("hex"),
  });

  if (!localeKey || localeKey === DEFAULT_PLATFORM_LANGUAGE) {
    return result("insufficient", "This locale has no Media PLP activation requirement.");
  }

  const kinds = new Set<string>();
  const visited = new Set<string>();
  let cursor: string | null = null;
  try {
    do {
      if (performance.now() >= deadline) {
        return result("insufficient", "Media PLP evidence exceeded the read budget.");
      }
      if (visited.size >= MAX_SOURCE_PAGES) {
        return result(
          "insufficient",
          "Required Media PLP inventory exceeds the verification limit.",
        );
      }
      const page = await listActivationPlpSources(localeKey, cursor, SOURCE_PAGE_SIZE, session);
      if (page.unmeasured?.some((scope) => scope !== PLP_NON_MEDIA_SOURCE_SCOPE)) {
        return result(
          "insufficient",
          "Part of the required Media PLP inventory could not be measured.",
        );
      }
      if (
        page.items.length > SOURCE_PAGE_SIZE ||
        identities.size + page.items.length > MAX_SOURCES
      ) {
        return result(
          "insufficient",
          "Required Media PLP inventory exceeds the verification limit.",
        );
      }
      for (const identity of page.items) {
        const key = identityKey(identity);
        if (
          !isAuthoritativeMachineLocalizedPlpEntityType(identity.kind) ||
          !hasText(identity.sourceId) ||
          identities.has(key)
        ) {
          return result(
            "insufficient",
            "A required Media PLP source identity could not be verified.",
          );
        }
        kinds.add(identity.kind);
        identities.set(key, identity);
      }
      cursor = page.nextCursor;
      if (cursor !== null) {
        if (!hasText(cursor) || visited.has(cursor)) {
          return result(
            "insufficient",
            "The end of the required Media PLP inventory could not be verified.",
          );
        }
        visited.add(cursor);
      }
    } while (cursor !== null);
  } catch {
    return result("insufficient", "The required Media PLP inventory is unavailable.");
  }

  if (LANGUAGE_ACTIVATION_PLP_OWNED_MEDIA_ENTITY_TYPES.some((kind) => !kinds.has(kind))) {
    return result("insufficient", "A required Media PLP family could not be measured.");
  }

  const sources = [...identities.values()];
  let gap = false;
  // The driver does not support parallel commands in a transaction.
  const step = session ? 1 : INSPECT_CONCURRENCY;
  try {
    for (let offset = 0; offset < sources.length; offset += step) {
      if (performance.now() >= deadline) {
        return result("insufficient", "Media PLP evidence exceeded the read budget.");
      }
      const batch = sources.slice(offset, offset + step);
      const observations = await Promise.all(
        batch.map((identity) => inspectActivationPlpSource(localeKey, identity, session)),
      );
      for (const [index, identity] of batch.entries()) {
        const live = observations[index]!;
        measured.set(identityKey(identity), live);
        if (
          (live.state !== "current" && live.state !== "gap") ||
          !hasText(live.version) ||
          !hasText(live.schemaVersion)
        ) {
          return result(
            "insufficient",
            "A required Media PLP source or its publication could not be verified.",
          );
        }
        gap ||= live.state === "gap";
      }
    }
  } catch {
    return result("insufficient", "A required Media PLP source or its publication is unavailable.");
  }

  try {
    // Work for a required identity counts even if its canonical version is
    // superseded or its current snapshot is usable. Failed history is not active.
    if (await hasActiveWorkForPlpSources(localeKey, sources, session)) {
      return result("active", "Required Media PLP work is pending or running for this locale.");
    }
  } catch {
    return result("insufficient", "Could not verify whether required Media PLP work is active.");
  }
  return gap
    ? result("gap", "Some required Media PLP publications are missing, stale, or unusable.")
    : result("complete", "All required Media PLP publications are current and usable.");
}
