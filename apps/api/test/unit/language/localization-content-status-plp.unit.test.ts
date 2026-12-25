import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";

import {
  LANGUAGE_ACTIVATION_PLP_OWNED_MEDIA_ENTITY_TYPES,
  MEDIA_PLP_ENTITY_TYPE,
  PUBLISHED_LOCALIZATION_SCHEMA_VERSION,
  type MediaResource,
  type PublishedLocalizedPresentationRecord,
} from "@hu/types";

import { plpContentStatusReader as reader } from "../../../src/modules/language/localization-content-status-plp.js";
import type { ContentStatusPage } from "../../../src/modules/language/localization-content-status.types.js";
import { listMediaResourcesMemory, resetMediaResourcesMemoryForTests } from "../../../src/modules/media-resources/persistence/media-resource.memory.store.js";
import { setMediaResourceForceMemoryForTests, upsertMediaResource } from "../../../src/modules/media-resources/persistence/media-resource.repository.js";
import { evaluateLocalizationContentIntegrity } from "../../../src/modules/language/published-localized-presentation/content-integrity.js";
import { publishAtomicMemory } from "../../../src/modules/language/published-localized-presentation/persistence/memory.store.js";
import {
  resetPublishedLocalizationPersistenceForTests,
  saveBuildingOrFailedSnapshot,
  setPublishedLocalizationFindFailureForTests,
} from "../../../src/modules/language/published-localized-presentation/persistence/repository.js";
import { evaluateLocalizationStructuralIntegrity } from "../../../src/modules/language/published-localized-presentation/structural-integrity.js";
import { mediaPlpDomainAdapter } from "../../../src/modules/language/published-localized-presentation/universal/adapters/media-plp-adapter.js";
import {
  registerPlpDomainAdapter,
  resetPlpDomainAdapterRegistryForTests,
} from "../../../src/modules/language/published-localized-presentation/universal/domain-adapter-registry.js";
import {
  listPlpAutoBuildWorkForTests,
  putPlpAutoBuildWorkForTests,
  resetPlpAutoBuildWorkStoreForTests,
  setPlpAutoBuildWorkForceMemoryForTests,
  upsertPendingPlpAutoBuildWork,
} from "../../../src/modules/language/published-localized-presentation/universal/plp-auto-build-work.repository.js";
import { resetMediaPlpAdapterRegistrationForTests } from "../../../src/modules/language/published-localized-presentation/universal/register-defaults.js";
import { mergeLocalizedLayersByProvenance } from "../../../src/modules/language/published-localized-presentation/validate-build-result.js";

const TRUSTED = MEDIA_PLP_ENTITY_TYPE.CIVIC_MEDIA_TRUSTED;
const TIMESTAMP = "2026-01-01T00:00:00.000Z";
const trustedId = { kind: TRUSTED, sourceId: "suspilne" };

function resetStores() {
  resetPlpDomainAdapterRegistryForTests();
  resetMediaPlpAdapterRegistrationForTests();
  resetMediaResourcesMemoryForTests();
  resetPlpAutoBuildWorkStoreForTests();
  resetPublishedLocalizationPersistenceForTests();
}

beforeEach(() => {
  setMediaResourceForceMemoryForTests(true);
  setPlpAutoBuildWorkForceMemoryForTests(true);
  resetStores();
});

afterEach(() => {
  resetStores();
  setMediaResourceForceMemoryForTests(false);
  setPlpAutoBuildWorkForceMemoryForTests(false);
});

async function collect<T>(
  read: (cursor: string | null) => Promise<ContentStatusPage<T>>,
  limit: number,
): Promise<T[]> {
  const result: T[] = [];
  const cursors = new Set<string>();
  let cursor: string | null = null;
  do {
    const page: ContentStatusPage<T> = await read(cursor);
    assert.ok(page.items.length <= limit);
    result.push(...page.items);
    cursor = page.nextCursor;
    if (cursor !== null) {
      assert.ok(!cursors.has(cursor), "cursor must advance");
      cursors.add(cursor);
    }
  } while (cursor !== null);
  return result;
}

function media(id: string, patch: Partial<MediaResource> = {}): MediaResource {
  return {
    id,
    resourceType: "TRUSTED_MEDIA",
    scopeType: "COUNTRY",
    countryCode: "UA",
    name: id,
    logoLabel: "TM",
    websiteUrl: "https://example.test/",
    categoryId: "international-wire-service",
    description: "Independent reporters verify sources before publication.",
    active: true,
    sortOrder: 1,
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
    ...patch,
  };
}

it("enumerates all five activation families and a Ukrainian snapshot gap without any queue row", async () => {
  const first = await reader.listSources("uk", null, 2);
  assert.ok(first.unmeasured?.includes("PLP_NON_MEDIA_SOURCES"));
  const identities = await collect((cursor) => reader.listSources("uk", cursor, 2), 2);
  const kinds = new Set(identities.map(({ kind }) => kind));
  assert.deepEqual(kinds, new Set(LANGUAGE_ACTIVATION_PLP_OWNED_MEDIA_ENTITY_TYPES));
  assert.ok(identities.some(({ kind, sourceId }) => kind === TRUSTED && sourceId === trustedId.sourceId));
  assert.equal(new Set(identities.map((identity) => JSON.stringify(identity))).size, identities.length);
  assert.deepEqual(
    await collect((cursor) => reader.listSources("uk", cursor, 8), 8),
    identities,
  );
  assert.deepEqual((await reader.listObserved("uk", null, 20)).items, []);
  const live = await reader.inspect("uk", trustedId);
  assert.equal(live.state, "gap");
  assert.equal(live.reason, "NO_PUBLISHED_SNAPSHOT");
  assert.ok(live.version);
  assert.equal(live.schemaVersion, PUBLISHED_LOCALIZATION_SCHEMA_VERSION);
  assert.deepEqual(listMediaResourcesMemory(), [], "reading must not seed the catalogs");
  assert.deepEqual(listPlpAutoBuildWorkForTests(), [], "reading must not enqueue work");
});

it("merges persisted trusted sources with fallback without restoring an inactive or unusable override", async () => {
  const before = await reader.inspect("uk", trustedId);
  await upsertMediaResource(media("suspilne"));
  await upsertMediaResource(media("a-current-ua"));
  await upsertMediaResource(media("zzz-current-ua"));
  await upsertMediaResource(media("reuters", { active: false }));
  await upsertMediaResource(media("afp", { description: " " }));
  await upsertMediaResource(media("bbc", { resourceType: "NEWS_SOURCE" }));
  await upsertMediaResource(media("news-only", { resourceType: "NEWS_SOURCE" }));

  const identities = await collect((cursor) => reader.listSources("uk", cursor, 1), 1);
  const ids = identities.filter(({ kind }) => kind === TRUSTED).map(({ sourceId }) => sourceId);
  assert.equal(ids[0], "a-current-ua");
  assert.equal(ids.at(-1), "zzz-current-ua");
  assert.equal(ids.filter((id) => id === trustedId.sourceId).length, 1);
  assert.ok(ids.includes("bbc"), "NEWS_SOURCE must not shadow a trusted catalog entry");
  for (const id of ["reuters", "afp", "news-only"]) assert.ok(!ids.includes(id), id);
  const after = await reader.inspect("uk", trustedId);
  assert.equal(after.state, "gap");
  assert.notEqual(after.version, before.version, "the current persisted explanation wins");
  assert.equal((await reader.inspect("uk", { kind: TRUSTED, sourceId: "reuters" })).state, "ineligible");
  assert.equal((await reader.inspect("uk", { kind: TRUSTED, sourceId: "afp" })).state, "unknown");
});

it("pages exact-locale work and does not turn source-original history or unknown domains into gaps", async () => {
  async function addWork(entityType: string, entityId: string, locale: string, status: "failed" | "running" | "pending" | "completed") {
    const { record } = await upsertPendingPlpAutoBuildWork({
      entityType, entityId, locale, canonicalVersion: `v-${entityId}`,
      contentRevision: 1, trigger: "ADMIN_REBUILD",
    });
    putPlpAutoBuildWorkForTests({
      ...record, status, failureCode: "PROVIDER_TIMEOUT", lastError: "must never be reported",
    });
  }
  await addWork("public_news", "news-1", "uk-UA", "failed");
  await addWork("participant_public", "participant-1", "uk-UA", "failed");
  await addWork(TRUSTED, "reuters", "uk-UA", "pending");
  await addWork(TRUSTED, "bbc", "uk-UA", "running");
  await addWork(TRUSTED, "cbc", "uk-UA", "completed");
  await addWork(TRUSTED, "different-locale", "uk", "running");
  await addWork("initiative", "initiative-1", "uk-UA", "failed");

  const workBefore = listPlpAutoBuildWorkForTests();
  const rows = await collect((cursor) => reader.listObserved("uk-UA", cursor, 2), 2);
  assert.deepEqual(rows.map(({ identity }) => identity?.sourceId), [
    "bbc", "reuters", "initiative-1", "participant-1", "news-1",
  ]);
  assert.deepEqual(rows.map(({ state }) => state), ["running", "pending", "failed", "failed", "failed"]);
  assert.equal(rows[2]?.reason, "PROVIDER_TIMEOUT");
  assert.doesNotMatch(JSON.stringify(rows), /must never be reported/);
  for (const row of rows.filter(({ state }) => state === "failed")) {
    const live = await reader.inspect("uk-UA", row.identity!);
    assert.equal(live.state, row.identity?.kind === "initiative" ? "unknown" : "ineligible");
  }
  assert.deepEqual(listPlpAutoBuildWorkForTests(), workBefore);
});

it("uses the adapter schema and requires a usable PUBLISHED pointer at the exact locale", async () => {
  const schema = "PLP.test-next";
  registerPlpDomainAdapter({
    ...mediaPlpDomainAdapter,
    async resolveCanonicalEntity(input) {
      const contract = await mediaPlpDomainAdapter.resolveCanonicalEntity(input);
      return contract && { ...contract, localizationSchemaVersion: schema };
    },
  });
  const locale = "uk";
  const contract = await mediaPlpDomainAdapter.resolveCanonicalEntity({
    entityType: TRUSTED, entityId: trustedId.sourceId, locale,
  });
  assert.ok(contract);
  const { canonicalPresentation, fieldPolicy, canonicalVersion } = contract;
  const { presentation, provenance } = mergeLocalizedLayersByProvenance({
    canonicalPresentation,
    layers: [{ source: "MACHINE", values: {
      explanation: "Суспільне мовлення України публікує перевірені новини та освітні програми для всіх громадян.",
    } }],
  });
  const integrityInput = { locale, canonicalPresentation, localizedPresentation: presentation, fieldPolicy };
  const snapshot: PublishedLocalizedPresentationRecord = {
    snapshotId: "snapshot-next",
    identity: { entityType: TRUSTED, entityId: trustedId.sourceId, locale, canonicalVersion, localizationSchemaVersion: schema },
    state: "PUBLISHED",
    contentRevision: 1,
    presentation,
    provenance,
    contentIntegrity: evaluateLocalizationContentIntegrity(integrityInput),
    structuralIntegrity: evaluateLocalizationStructuralIntegrity(integrityInput),
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
  };
  await saveBuildingOrFailedSnapshot({ ...snapshot, snapshotId: "only-history", state: "FAILED" });
  assert.equal((await reader.inspect(locale, trustedId)).reason, "NO_PUBLISHED_SNAPSHOT");

  assert.ok(publishAtomicMemory({ candidate: {
    ...snapshot,
    snapshotId: "stale-canonical",
    identity: { ...snapshot.identity, canonicalVersion: "v-historical" },
  } }).ok);
  assert.equal((await reader.inspect(locale, trustedId)).reason, "CANONICAL_VERSION_MISMATCH");

  assert.ok(publishAtomicMemory({ candidate: {
    ...snapshot,
    snapshotId: "stale-schema",
    identity: { ...snapshot.identity, localizationSchemaVersion: PUBLISHED_LOCALIZATION_SCHEMA_VERSION },
  } }).ok);
  assert.equal((await reader.inspect(locale, trustedId)).reason, "SCHEMA_VERSION_MISMATCH");

  const { structuralIntegrity: _attestation, ...withoutStructuralIntegrity } = snapshot;
  assert.ok(publishAtomicMemory({ candidate: {
    ...withoutStructuralIntegrity, snapshotId: "no-structural-attestation",
  } }).ok);
  assert.equal((await reader.inspect(locale, trustedId)).reason, "LOCALIZATION_STRUCTURAL_INTEGRITY_MISSING");

  assert.ok(publishAtomicMemory({ candidate: { ...snapshot, contentRevision: 10 } }).ok);
  assert.deepEqual(await reader.inspect(locale, trustedId), {
    state: "current", version: canonicalVersion, schemaVersion: schema, reason: "OK",
  });
  assert.equal((await reader.inspect("uk-UA", trustedId)).reason, "NO_PUBLISHED_SNAPSHOT");
  setPublishedLocalizationFindFailureForTests(true);
  assert.equal((await reader.inspect(locale, trustedId)).state, "unknown");
});
