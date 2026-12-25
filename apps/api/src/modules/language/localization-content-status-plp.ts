import {
  DEFAULT_PLATFORM_LANGUAGE,
  isAuthoritativeMachineLocalizedPlpEntityType,
  isLocalizationSourceOriginalEntityType,
  MEDIA_PLP_EDITORIAL_ENTITY_ID,
  MEDIA_PLP_ENTITY_TYPE,
  mediaPlpEditorialEntityId,
  mediaPlpFactCheckEntityId,
  mediaPlpPrincipleEntityId,
  mediaPlpPropagandaEntityId,
  mediaPlpTrustedEntityId,
  normalizeLanguageRegistryLocaleKey,
  type PlpLocalizableEntityContract,
} from "@hu/types";

import { MONGO_COLLECTIONS } from "../../infrastructure/mongodb/mongo-collections.js";
import { connectMongoClient } from "../../infrastructure/mongodb/mongo-connection.js";
import { getMongoCollection } from "../../infrastructure/mongodb/mongo-database.js";
import { FACT_CHECK_RESOURCES } from "../civic-media-center/content/fact-checking.js";
import { PROPAGANDA_ANALYSIS_RESOURCES } from "../civic-media-center/content/propaganda-analysis.js";
import { CIVIC_MEDIA_SELECTION_PRINCIPLES } from "../civic-media-center/content/sections.js";
import { TRUSTED_MEDIA_RESOURCES } from "../civic-media-center/content/trusted-media.js";
import {
  listMediaResources,
  mediaResourcePersistenceUsesMemory,
} from "../media-resources/persistence/media-resource.repository.js";
import type {
  ContentStatusIdentity,
  ContentStatusObserved,
  ContentStatusReader,
} from "./localization-content-status.types.js";
import { MEDIA_PLP_CAROUSEL_TRUSTED_WORLD_LIMIT } from "./media-plp-carousel/constants.js";
import { resolveTrustedMediaEditorialCanonical } from "./published-localized-presentation/media/trusted-editorial-source.js";
import { findCurrentPublishedPresentation } from "./published-localized-presentation/persistence/repository.js";
import { getPlpDomainAdapter } from "./published-localized-presentation/universal/domain-adapter-registry.js";
import {
  listPlpAutoBuildWorkForTests,
  normalizePlpAutoBuildFailureClass,
  type PlpAutoBuildWorkRecord,
  usePlpAutoBuildWorkMemory,
} from "./published-localized-presentation/universal/plp-auto-build-work.repository.js";
import { ensureMediaPlpAdapterRegistered } from "./published-localized-presentation/universal/register-defaults.js";
import { classifyUsableLocalizedPresentation } from "./published-localized-presentation/usability.js";

const MAX_PAGE_SIZE = 50;
const PAGE_QUERY_TIMEOUT_MS = 1_500;
const UNMEASURED_SOURCE_SCOPE = ["PLP_NON_MEDIA_SOURCES"] as const;
const TRUSTED_KIND = MEDIA_PLP_ENTITY_TYPE.CIVIC_MEDIA_TRUSTED;
const TRUSTED_CURSOR_PREFIX = "trusted:";
const WORK_STATES = ["failed", "pending", "running"] as const;
type ObservedWorkState = (typeof WORK_STATES)[number];
type WorkRow = Pick<
  PlpAutoBuildWorkRecord,
  "workKey" | "entityType" | "entityId" | "canonicalVersion" | "failureCode"
> & { status: ObservedWorkState };

// The activation owner uses the packaged editorial, principles and two resource
// catalogs. Trusted Media additionally has persisted, independently edited
// WORLD and COUNTRY sources sharing the same PLP identity space.
const PACKAGED_SOURCES: readonly ContentStatusIdentity[] = [
  {
    kind: MEDIA_PLP_ENTITY_TYPE.CIVIC_MEDIA_EDITORIAL,
    sourceId: mediaPlpEditorialEntityId(MEDIA_PLP_EDITORIAL_ENTITY_ID),
  },
  ...CIVIC_MEDIA_SELECTION_PRINCIPLES.map(({ id }) => ({
    kind: MEDIA_PLP_ENTITY_TYPE.CIVIC_MEDIA_PRINCIPLE,
    sourceId: mediaPlpPrincipleEntityId(id),
  })),
  ...FACT_CHECK_RESOURCES.map(({ id }) => ({
    kind: MEDIA_PLP_ENTITY_TYPE.CIVIC_MEDIA_FACT_CHECK,
    sourceId: mediaPlpFactCheckEntityId(id),
  })),
  ...PROPAGANDA_ANALYSIS_RESOURCES.map(({ id }) => ({
    kind: MEDIA_PLP_ENTITY_TYPE.CIVIC_MEDIA_PROPAGANDA,
    sourceId: mediaPlpPropagandaEntityId(id),
  })),
];
const PACKAGED_TRUSTED_IDS = new Set(
  TRUSTED_MEDIA_RESOURCES.slice(0, MEDIA_PLP_CAROUSEL_TRUSTED_WORLD_LIMIT).map(
    ({ id }) => mediaPlpTrustedEntityId(id),
  ),
);

function pageSize(limit: number): number {
  return Math.min(MAX_PAGE_SIZE, Math.max(1, Math.trunc(limit) || 1));
}

// Match Mongo's simple collation when merging Mongo IDs with packaged IDs.
function compareKeys(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

async function listPersistedTrustedIds(after: string, limit: number): Promise<string[]> {
  if (mediaResourcePersistenceUsesMemory()) {
    const rows = await listMediaResources({ resourceType: "TRUSTED_MEDIA", active: true });
    return rows.map(({ id }) => id)
      .filter((id) => compareKeys(id, after) > 0)
      .sort(compareKeys)
      .slice(0, limit);
  }
  await connectMongoClient();
  const rows = await getMongoCollection<{ id: string }>(MONGO_COLLECTIONS.mediaResources)
    .find(
      { resourceType: "TRUSTED_MEDIA", active: true, id: { $type: "string", $gt: after } },
      { projection: { _id: 0, id: 1 } },
    )
    .sort({ id: 1 })
    .maxTimeMS(PAGE_QUERY_TIMEOUT_MS)
    .limit(limit)
    .toArray();
  return rows.map(({ id }) => id);
}

function isObservedWork(row: PlpAutoBuildWorkRecord): row is WorkRow & PlpAutoBuildWorkRecord {
  return row.status === "failed" || row.status === "pending" || row.status === "running";
}

async function listWorkRows(locale: string, after: string, limit: number): Promise<WorkRow[]> {
  if (usePlpAutoBuildWorkMemory()) {
    return listPlpAutoBuildWorkForTests()
      .filter(isObservedWork)
      .filter((row) => row.locale === locale && compareKeys(row.workKey, after) > 0)
      .sort((a, b) => compareKeys(a.workKey, b.workKey))
      .slice(0, limit);
  }
  await connectMongoClient();
  return getMongoCollection<WorkRow>(MONGO_COLLECTIONS.plpAutoBuildWork)
    .find(
      {
        locale,
        status: { $in: [...WORK_STATES] },
        workKey: { $type: "string", $gt: after },
      },
      {
        projection: {
          _id: 0, workKey: 1, entityType: 1, entityId: 1, canonicalVersion: 1,
          status: 1, failureCode: 1,
        },
      },
    )
    .sort({ workKey: 1 })
    .maxTimeMS(PAGE_QUERY_TIMEOUT_MS)
    .limit(limit)
    .toArray();
}

function observe(row: WorkRow): ContentStatusObserved {
  // Never expose legacy lastError, failure details, or the batch checkpoint.
  const failureClass = normalizePlpAutoBuildFailureClass(
    typeof row.failureCode === "string" ? row.failureCode : null,
  );
  return {
    identity: typeof row.entityType === "string" && row.entityType.trim() &&
        typeof row.entityId === "string" && row.entityId.trim()
      ? { kind: row.entityType, sourceId: row.entityId }
      : null,
    version: typeof row.canonicalVersion === "string" && row.canonicalVersion.trim()
      ? row.canonicalVersion
      : null,
    state: row.status,
    reason: row.status === "failed"
      ? (failureClass !== "UNKNOWN" ? failureClass : "PLP_WORK_FAILED")
      : row.status === "pending" ? "PLP_WORK_PENDING" : "PLP_WORK_RUNNING",
  };
}

export const plpContentStatusReader: ContentStatusReader = {
  async listSources(locale, cursor, limit) {
    const localeKey = normalizeLanguageRegistryLocaleKey(locale);
    const unmeasured = UNMEASURED_SOURCE_SCOPE;
    if (!localeKey || localeKey === DEFAULT_PLATFORM_LANGUAGE) {
      return { items: [], nextCursor: null, unmeasured };
    }

    const size = pageSize(limit);
    if (cursor === null || cursor.startsWith("packaged:")) {
      // Offset is used only for the immutable packaged inventory, never Mongo.
      const start = cursor === null ? 0 : Number(cursor.slice("packaged:".length));
      if (!Number.isInteger(start) || start < 0 || start >= PACKAGED_SOURCES.length) {
        throw new Error("INVALID_PLP_SOURCE_CURSOR");
      }
      const items = PACKAGED_SOURCES.slice(start, start + size);
      const end = start + items.length;
      return {
        items,
        nextCursor: end < PACKAGED_SOURCES.length ? `packaged:${end}` : TRUSTED_CURSOR_PREFIX,
        unmeasured,
      };
    }
    if (!cursor.startsWith(TRUSTED_CURSOR_PREFIX)) {
      throw new Error("INVALID_PLP_SOURCE_CURSOR");
    }
    const after = cursor.slice(TRUSTED_CURSOR_PREFIX.length);
    const persisted = await listPersistedTrustedIds(after, size + 1);
    const candidates = [...new Set([
      ...persisted,
      ...[...PACKAGED_TRUSTED_IDS].filter((id) => compareKeys(id, after) > 0),
    ])].sort(compareKeys);
    const page = candidates.slice(0, size);
    const items: ContentStatusIdentity[] = [];
    for (const sourceId of page) {
      const live = await resolveTrustedMediaEditorialCanonical(sourceId);
      if (live.sourcePublic && live.canonicalUsable) {
        items.push({ kind: TRUSTED_KIND, sourceId });
      }
    }
    // Advance over rejected candidates too. Inactive/malformed persisted rows
    // can shadow the packaged source; an empty page may still have a successor.
    return {
      items,
      nextCursor: candidates.length > size ? `${TRUSTED_CURSOR_PREFIX}${page.at(-1)!}` : null,
      unmeasured,
    };
  },

  async listObserved(locale, cursor, limit) {
    const localeKey = normalizeLanguageRegistryLocaleKey(locale);
    if (!localeKey) return { items: [], nextCursor: null };
    const size = pageSize(limit);
    const rows = await listWorkRows(localeKey, cursor ?? "", size + 1);
    const page = rows.slice(0, size);
    return {
      items: page.map(observe),
      nextCursor: rows.length > size ? page.at(-1)!.workKey : null,
    };
  },

  async inspect(locale, identity) {
    const { kind: entityType, sourceId: entityId } = identity;
    if (isLocalizationSourceOriginalEntityType(entityType)) {
      return { state: "ineligible", version: null, reason: "SOURCE_ORIGINAL" };
    }
    if (!isAuthoritativeMachineLocalizedPlpEntityType(entityType)) {
      return { state: "unknown", version: null, reason: "PLP_SOURCE_DOMAIN_UNMEASURED" };
    }
    const localeKey = normalizeLanguageRegistryLocaleKey(locale);
    if (!localeKey || localeKey === DEFAULT_PLATFORM_LANGUAGE) {
      return { state: "ineligible", version: null, reason: "NO_PLP_LOCALE_OBLIGATION" };
    }

    const input = { entityType, entityId, locale: localeKey };
    let contract: PlpLocalizableEntityContract | null;
    try {
      // In-process policy registration, as on the public PLP read path.
      ensureMediaPlpAdapterRegistered();
      const adapter = getPlpDomainAdapter(entityType);
      if (!adapter) return { state: "unknown", version: null, reason: "PLP_ADAPTER_UNAVAILABLE" };
      // The build adapter exposes the live schema, but not source visibility.
      // Check trusted visibility using the same read-only canonical authority.
      const trusted = entityType === TRUSTED_KIND
        ? await resolveTrustedMediaEditorialCanonical(entityId)
        : null;
      if (trusted) {
        if (
          !trusted.sourcePublic ||
          (trusted.authority === "trusted_media_catalog" && !PACKAGED_TRUSTED_IDS.has(entityId))
        ) {
          return { state: "ineligible", version: null, reason: "PLP_SOURCE_NOT_PUBLIC_OR_MISSING" };
        }
        if (!trusted.canonicalUsable) {
          return { state: "unknown", version: null, reason: "CANONICAL_SOURCE_UNUSABLE" };
        }
      }
      contract = await adapter.resolveCanonicalEntity(input);
      if (trusted && contract?.canonicalVersion !== trusted.canonicalVersion) {
        return { state: "unknown", version: null, reason: "PLP_SOURCE_CHANGED_DURING_READ" };
      }
    } catch {
      return { state: "unknown", version: null, reason: "PLP_SOURCE_LOOKUP_UNAVAILABLE" };
    }
    if (!contract) {
      return { state: "ineligible", version: null, reason: "PLP_SOURCE_NOT_PUBLIC_OR_MISSING" };
    }

    const version = contract.canonicalVersion;
    const schemaVersion = contract.localizationSchemaVersion;
    try {
      const snapshot = await findCurrentPublishedPresentation(input);
      const usability = classifyUsableLocalizedPresentation({
        locale: localeKey,
        liveCanonicalVersion: version,
        liveLocalizationSchemaVersion: schemaVersion,
        canonicalPresentation: contract.canonicalPresentation,
        snapshot,
      });
      return {
        state: usability.allowPublishedLocalized ? "current" : "gap",
        version,
        schemaVersion,
        reason: usability.resolveReasonCode ?? usability.reason,
      };
    } catch {
      return { state: "unknown", version, schemaVersion, reason: "PLP_SNAPSHOT_LOOKUP_UNAVAILABLE" };
    }
  },
};
