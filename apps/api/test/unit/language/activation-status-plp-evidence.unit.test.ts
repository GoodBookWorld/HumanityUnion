import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";

import {
  LANGUAGE_ACTIVATION_PLP_OWNED_MEDIA_ENTITY_TYPES,
  MEDIA_PLP_ENTITY_TYPE,
  type MediaResource,
  type PublishedLocalizedPresentationRecord,
} from "@hu/types";

import { readActivationPlpEvidence } from "../../../src/modules/language/language-localization-activation/activation-status-plp-evidence.js";
import { plpContentStatusReader } from "../../../src/modules/language/localization-content-status-plp.js";
import type { ContentStatusIdentity } from "../../../src/modules/language/localization-content-status.types.js";
import { evaluateLocalizationContentIntegrity } from "../../../src/modules/language/published-localized-presentation/content-integrity.js";
import {
  getPublishedLocalizationMemoryStoreStatsForTests,
  publishAtomicMemory,
} from "../../../src/modules/language/published-localized-presentation/persistence/memory.store.js";
import {
  resetPublishedLocalizationPersistenceForTests,
  setPublishedLocalizationFindFailureForTests,
} from "../../../src/modules/language/published-localized-presentation/persistence/repository.js";
import {
  evaluateLocalizationStructuralIntegrity,
  listRequiredLocalizationSourcePaths,
} from "../../../src/modules/language/published-localized-presentation/structural-integrity.js";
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
import {
  listMediaResourcesMemory,
  resetMediaResourcesMemoryForTests,
} from "../../../src/modules/media-resources/persistence/media-resource.memory.store.js";
import {
  setMediaResourceForceMemoryForTests,
  upsertMediaResource,
} from "../../../src/modules/media-resources/persistence/media-resource.repository.js";

const LOCALE = "uk-ua";
const TRUSTED = MEDIA_PLP_ENTITY_TYPE.CIVIC_MEDIA_TRUSTED;
const EDITORIAL = MEDIA_PLP_ENTITY_TYPE.CIVIC_MEDIA_EDITORIAL;
const TIMESTAMP = "2026-01-01T00:00:00.000Z";
const trustedIdentity = { kind: TRUSTED, sourceId: "suspilne" };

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

function trusted(id: string, patch: Partial<MediaResource> = {}): MediaResource {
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

async function requiredIdentities(): Promise<ContentStatusIdentity[]> {
  const all: ContentStatusIdentity[] = [];
  let cursor: string | null = null;
  do {
    const page = await plpContentStatusReader.listSources(LOCALE, cursor, 50);
    all.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== null);
  assert.deepEqual(
    new Set(all.map(({ kind }) => kind)),
    new Set(LANGUAGE_ACTIVATION_PLP_OWNED_MEDIA_ENTITY_TYPES),
  );
  return all;
}

async function publish(
  { kind: entityType, sourceId: entityId }: ContentStatusIdentity,
  options: {
    locale?: string;
    revision?: number;
    schema?: string;
    omitStructural?: boolean;
    untranslated?: boolean;
  } = {},
) {
  const { locale = LOCALE, revision = 1 } = options;
  const contract = await mediaPlpDomainAdapter.resolveCanonicalEntity({
    entityType,
    entityId,
    locale,
  });
  assert.ok(contract);
  const { canonicalPresentation, fieldPolicy } = contract;
  const { presentation, provenance } = mergeLocalizedLayersByProvenance({
    canonicalPresentation,
    layers: [
      {
        source: "MACHINE",
        values: options.untranslated
          ? {}
          : Object.fromEntries(
              listRequiredLocalizationSourcePaths(canonicalPresentation, fieldPolicy).map(
                (path) => [
                  path,
                  "Незалежні журналісти перевіряють джерела перед публікацією матеріалів.",
                ],
              ),
            ),
      },
    ],
  });
  const integrityInput = {
    locale,
    canonicalPresentation,
    localizedPresentation: presentation,
    fieldPolicy,
    evaluatedAt: TIMESTAMP,
  };
  const candidate: PublishedLocalizedPresentationRecord = {
    snapshotId: `${entityType}:${entityId}:${locale}:${revision}`,
    identity: {
      entityType,
      entityId,
      locale,
      canonicalVersion: contract.canonicalVersion,
      localizationSchemaVersion: options.schema ?? contract.localizationSchemaVersion,
    },
    state: "PUBLISHED",
    contentRevision: revision,
    presentation,
    provenance,
    contentIntegrity: evaluateLocalizationContentIntegrity(integrityInput),
    ...(!options.omitStructural && {
      structuralIntegrity: evaluateLocalizationStructuralIntegrity(integrityInput),
    }),
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
  };
  assert.ok(publishAtomicMemory({ candidate }).ok);
}

async function publishAll() {
  for (const identity of await requiredIdentities()) await publish(identity);
}

async function setWork(
  identity: ContentStatusIdentity,
  status: "pending" | "running" | "failed" | "completed",
  locale = LOCALE,
) {
  const { record } = await upsertPendingPlpAutoBuildWork({
    entityType: identity.kind,
    entityId: identity.sourceId,
    locale,
    canonicalVersion: "historical-canonical-version",
    contentRevision: 1,
    trigger: "ADMIN_REBUILD",
  });
  putPlpAutoBuildWorkForTests({ ...record, status });
}

it("reports a gap without work or seeding and returns deterministic evidence once all five families are current", async () => {
  const before = await readActivationPlpEvidence("uk-UA");
  assert.equal(before.state, "gap");
  assert.deepEqual(listMediaResourcesMemory(), []);
  assert.deepEqual(listPlpAutoBuildWorkForTests(), []);
  assert.equal(getPublishedLocalizationMemoryStoreStatsForTests().snapshotCount, 0);

  await publishAll();
  const counts = getPublishedLocalizationMemoryStoreStatsForTests();
  const complete = await readActivationPlpEvidence(LOCALE);
  assert.equal(complete.state, "complete");
  assert.match(complete.basis, /^[a-f0-9]{64}$/);
  assert.notEqual(complete.basis, before.basis);
  assert.deepEqual(await readActivationPlpEvidence("uk-UA"), complete);
  assert.equal(
    (await readActivationPlpEvidence("uk")).state,
    "gap",
    "published pointers are exact-locale",
  );
  assert.deepEqual(getPublishedLocalizationMemoryStoreStatsForTests(), counts);
  assert.deepEqual(listMediaResourcesMemory(), []);
  assert.deepEqual(listPlpAutoBuildWorkForTests(), []);
});

it("checks fresh exact-locale activity for required identities despite failed history and current snapshots", async () => {
  await publishAll();
  for (let i = 0; i < 80; i++)
    await setWork({ kind: EDITORIAL, sourceId: `history-${i}` }, "failed");
  await setWork({ kind: "initiative", sourceId: "initiative-1" }, "pending");
  await setWork({ kind: "public_news", sourceId: "news-1" }, "running");
  await setWork({ kind: "participant_public", sourceId: "participant-1" }, "running");
  await setWork({ kind: TRUSTED, sourceId: "not-an-authoritative-source" }, "running");
  await setWork(trustedIdentity, "pending", "uk");
  const complete = await readActivationPlpEvidence(LOCALE);
  assert.equal(complete.state, "complete");

  for (const status of ["pending", "running", "completed"] as const) {
    await setWork(trustedIdentity, status);
    const workBefore = listPlpAutoBuildWorkForTests();
    const evidence = await readActivationPlpEvidence(LOCALE);
    if (status === "completed") assert.deepEqual(evidence, complete);
    else {
      assert.equal(evidence.state, "active");
      assert.notEqual(evidence.basis, complete.basis);
    }
    assert.deepEqual(listPlpAutoBuildWorkForTests(), workBefore);
  }
});

it("uses the live schema, canonical version, published identity, and real usability in revalidation evidence", async () => {
  await publishAll();
  const complete = await readActivationPlpEvidence(LOCALE);
  assert.equal(complete.state, "complete");
  await publish(trustedIdentity, { revision: 2 });
  const republished = await readActivationPlpEvidence(LOCALE);
  assert.equal(republished.state, "complete");
  assert.notEqual(republished.basis, complete.basis);

  await upsertMediaResource(trusted("suspilne"));
  const stale = await readActivationPlpEvidence(LOCALE);
  assert.equal(stale.state, "gap");
  assert.notEqual(stale.basis, republished.basis);
  await publish(trustedIdentity, { revision: 4 });
  const current = await readActivationPlpEvidence(LOCALE);
  assert.equal(current.state, "complete");

  const schema = "PLP.next-test-schema";
  resetPlpDomainAdapterRegistryForTests();
  resetMediaPlpAdapterRegistrationForTests();
  registerPlpDomainAdapter({
    ...mediaPlpDomainAdapter,
    async resolveCanonicalEntity(input) {
      const contract = await mediaPlpDomainAdapter.resolveCanonicalEntity(input);
      return input.entityType === TRUSTED && input.entityId === "suspilne" && contract
        ? { ...contract, localizationSchemaVersion: schema }
        : contract;
    },
  });
  const schemaGap = await readActivationPlpEvidence(LOCALE);
  assert.equal(schemaGap.state, "gap");
  assert.notEqual(schemaGap.basis, stale.basis);
  await publish(trustedIdentity, { schema, revision: 6, omitStructural: true });
  assert.equal((await readActivationPlpEvidence(LOCALE)).state, "gap");
  await publish(trustedIdentity, { schema, revision: 8, untranslated: true });
  assert.equal((await readActivationPlpEvidence(LOCALE)).state, "gap");
  await publish(trustedIdentity, { schema, revision: 10 });
  const updated = await readActivationPlpEvidence(LOCALE);
  assert.equal(updated.state, "complete");
  assert.notEqual(updated.basis, current.basis);
});

it("exhausts the trusted inventory, including persisted sources beyond the first page", async () => {
  for (let i = 0; i < 30; i++) await upsertMediaResource(trusted(`a-source-${i}`));
  await publishAll();
  const complete = await readActivationPlpEvidence(LOCALE);
  assert.equal(complete.state, "complete");
  await upsertMediaResource(trusted("zz-last-authoritative-source"));
  const lateGap = await readActivationPlpEvidence(LOCALE);
  assert.equal(lateGap.state, "gap");
  assert.notEqual(lateGap.basis, complete.basis);

  await publish({ kind: TRUSTED, sourceId: "zz-last-authoritative-source" });
  const updated = await readActivationPlpEvidence(LOCALE);
  assert.equal(updated.state, "complete");
  assert.notEqual(updated.basis, complete.basis);
});

it("fails closed on unavailable, unknown, malformed, or excessive required evidence", async () => {
  setPublishedLocalizationFindFailureForTests(true);
  assert.equal((await readActivationPlpEvidence(LOCALE)).state, "insufficient");
  setPublishedLocalizationFindFailureForTests(false);
  await upsertMediaResource(trusted("zz-unusable", { description: " " }));
  assert.equal((await readActivationPlpEvidence(LOCALE)).state, "insufficient");
  await upsertMediaResource(trusted("zz-unusable", { active: false, description: " " }));
  assert.equal(
    (await readActivationPlpEvidence(LOCALE)).state,
    "gap",
    "a private source is excluded",
  );

  await upsertMediaResource(trusted(" malformed "));
  const malformed = await readActivationPlpEvidence(LOCALE);
  assert.equal(malformed.state, "insufficient");
  assert.match(malformed.reason, /inventory could not be measured/);
  await upsertMediaResource(trusted(" malformed ", { active: false }));

  for (let i = 0; i < 260; i++) await upsertMediaResource(trusted(`excessive-${i}`));
  const excessive = await readActivationPlpEvidence(LOCALE);
  assert.equal(excessive.state, "insufficient");
  assert.match(excessive.reason, /inventory exceeds the verification limit/);
});
