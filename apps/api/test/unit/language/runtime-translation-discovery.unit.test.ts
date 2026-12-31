import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { WebUiMessagePackRecord, WebUiMessageTree } from "@hu/types";

import {
  discoverRuntimeTranslationReviews,
  mergeFrozenRuntimeReviews,
  runtimeDiscoveryHistory,
} from "../../../src/modules/web-ui-message-packs/runtime-translation-discovery.js";
import {
  observeLocaleTranslationReview,
  summarizeTranslationReviewBatches,
  type LocaleTranslationReviewInput,
} from "../../../src/modules/web-ui-message-packs/plan-translation-review.js";
import {
  freezeRuntimeTranslationReview,
  readRuntimeTranslationReviewApprovals,
  recordTranslationReviewApproval,
  resetTranslationReviewApprovalsForTests,
} from "../../../src/modules/web-ui-message-packs/translation-review-evidence.js";
import {
  prepareCatalogSource,
} from "../../../src/modules/web-ui-message-packs/observe-web-ui-synchronization.js";
import { planReviewedWebUiPublication } from "../../../src/modules/web-ui-message-packs/plan-reviewed-web-ui-publication.js";
import { fingerprintWebUiEnglishLeaf as hash } from "../../../src/modules/web-ui-message-packs/web-ui-draft-builder.js";
import type {
  WebUiDiscoveryBaselineVersion,
} from "../../../src/modules/web-ui-message-packs/web-ui-discovery-baseline.js";

const date = "2026-01-01T00:00:00Z";
const locale = "es";
const noApprovals = { batches: [], approvals: new Map() };
const messages = (values: Record<string, string>): WebUiMessageTree => ({ navigation: values });

function snapshot(
  identity: string,
  english: Record<string, string>,
  packaged: Record<string, string>,
): WebUiDiscoveryBaselineVersion {
  const qualify = <T>(values: Record<string, T>) =>
    Object.fromEntries(Object.entries(values).map(([key, value]) => [`navigation.${key}`, value]));
  return {
    catalogIdentity: identity,
    englishByPath: qualify(english),
    targetFingerprintsByLocale: { es: qualify(Object.fromEntries(
      Object.entries(packaged).map(([key, value]) => [key, hash(value)]),
    )) },
  };
}

function history(current: WebUiDiscoveryBaselineVersion, previousVersions: WebUiDiscoveryBaselineVersion[] = []) {
  return runtimeDiscoveryHistory({
    status: "ready",
    catalogIdentity: current.catalogIdentity,
    currentVersion: current,
    initialAnchor: previousVersions.at(-1) ?? current,
    previousVersions,
  });
}

function input(
  english: Record<string, string>,
  packaged: Record<string, string>,
  published: Record<string, string>,
  stamps: Record<string, string> = {},
): LocaleTranslationReviewInput & { published: WebUiMessagePackRecord; languageId: string } {
  const tree = messages(english);
  return {
    languageId: "es-fixture",
    locale,
    catalogs: {
      source: prepareCatalogSource(tree, "api_packaged_english"),
      parity: null,
      englishPackage: { status: "available", messages: tree },
    },
    packaged: messages(packaged),
    activation: null,
    published: {
      packId: "fixture",
      locale,
      revision: 1,
      status: "published",
      messages: messages(published),
      sourceFingerprintsByPath: Object.fromEntries(Object.entries(stamps).map(([key, source]) => [`navigation.${key}`, hash(source)])),
      createdAt: date,
      updatedAt: date,
      updatedByParticipantId: null,
      sourceNote: null,
    },
  };
}

afterEach(() => resetTranslationReviewApprovalsForTests());

test("first-seen catalogs do not certify historical values; safely classify missing or malformed leaves", () => {
  const english = { legacy: "Older text", prepared: "Open {page}", generate: "A new page", broken: "Review history", invalid: "Choose {page}" };
  const pkg = { legacy: "Texto anterior", prepared: "Abre {page}", broken: "Revisar el historial", invalid: "Elegir" };
  const current = input(english, pkg, { legacy: "Texto anterior", broken: " " });
  const result = discoverRuntimeTranslationReviews(current, history(snapshot("anchor", english, pkg)), []);
  assert.deepEqual(result.counts, { ready: 0, confirm: 0, replace: 0, packaged: 1, languageNeutral: 0, needsPreparation: 2, blocked: 1, historical: 1 });
  assert.equal(result.batches[0]?.entries[0]?.path, "navigation.prepared");
  assert.equal(result.batches[0]?.entries[0]?.expectedTarget, null);
  assert.equal(result.batches[0]?.entries[0]?.operation, "insert");
});

test("retained release history detects skipped changes and preserves manual and unknown wording", () => {
  const english = { confirm: "New meaning", replace: "Same meaning", manual: "Same meaning", unknown: "Same meaning", newKey: "New page" };
  const pkg = { confirm: "Texto publicado", replace: "Texto nuevo", manual: "Texto de paquete nuevo", unknown: "Alternativa", newKey: "Página nueva" };
  const v1 = snapshot("anchor", { ...english, confirm: "Old meaning" }, { ...pkg, replace: "Texto viejo", manual: "Texto de paquete", unknown: "Texto sin evidencia" });
  const v2 = snapshot("skipped", english, pkg);
  const current = input(english, pkg, {
    confirm: "Texto publicado", replace: "Texto viejo", manual: "Mi corrección", unknown: "Texto sin evidencia",
  }, { confirm: "Old meaning", replace: "Same meaning", manual: "Same meaning" });
  const result = discoverRuntimeTranslationReviews(current, history(snapshot("head", english, pkg), [v2, v1]), []);
  assert.deepEqual(result.counts, { ready: 0, confirm: 1, replace: 1, packaged: 1, languageNeutral: 0, needsPreparation: 0, blocked: 2, historical: 0 });
  const found = Object.fromEntries(result.batches.flatMap(({ entries }) => entries.map((entry) => [entry.path, entry])));
  assert.equal(found["navigation.replace"]?.expectedTarget, "Texto viejo");
  assert.equal(found["navigation.confirm"]?.previousSource, "Old meaning");
  assert.equal(found["navigation.confirm"]?.target, "Texto publicado");
  assert.equal(found["navigation.newKey"]?.operation, "insert");
  assert.ok(!found["navigation.manual"] && !found["navigation.unknown"]);
  const blocked = discoverRuntimeTranslationReviews({ ...current, activation: "running" }, history(v2, [v1]), []);
  assert.equal(blocked.batches.length, 0);
  assert.equal(blocked.counts.blocked, 5);
  assert.equal(discoverRuntimeTranslationReviews({ ...current, locale: "ar", published: { ...current.published, locale: "ar" } }, history(v2, [v1]), []).counts.packaged, 1);
});

test("unsafe paths, scalar ancestors, aliases and protected paths cannot be mistaken for missing", () => {
  const english = messages({ protectedVideoChat: "Call", dot: "Text" });
  const current = input({}, {}, {});
  const source = { ...english, navigation: { protectedVideoChat: "Call", branch: { leaf: "Text" }, names: { title: "Title" } } };
  const result = discoverRuntimeTranslationReviews({
    ...current,
    catalogs: { ...current.catalogs, source: prepareCatalogSource(source, "api_packaged_english") },
    published: { ...current.published, messages: { navigation: { branch: "Non-tree", "names.title": "Literal" } } },
  }, { previousSource: () => undefined, previousPackagedFingerprint: () => undefined }, []);
  assert.equal(result.counts.blocked, 3);
  assert.equal(result.counts.needsPreparation, 0);
});

test("discovery is repeatable and unsigned; approvals freeze exact groups with no replay", async () => {
  const english = { a: "First page", b: "Second page" };
  const pkg = { a: "Primera página", b: "Segunda página" };
  const current = input(english, pkg, {});
  const prior = history(snapshot("head", english, pkg), [snapshot("anchor", {}, {})]);
  const first = discoverRuntimeTranslationReviews(current, prior, []);
  assert.deepEqual(discoverRuntimeTranslationReviews(current, prior, []), first);
  assert.deepEqual(await readRuntimeTranslationReviewApprovals(current.published), []);
  const unsigned = { ...noApprovals, batches: first.batches };
  const observations = observeLocaleTranslationReview(unsigned, current);
  const [presented] = summarizeTranslationReviewBatches(unsigned, observations);
  assert.equal(presented?.state, "review");
  assert.equal(planReviewedWebUiPublication(current, unsigned, observations)?.plan.eligibleCount, 0);
  const frozen = freezeRuntimeTranslationReview(presented!);
  assert.deepEqual(frozen, first.batches[0]);
  const receipt = { evidenceDigest: frozen!.evidenceDigest, approvedByParticipantId: "reviewer", approvedAt: date };
  await Promise.all([
    recordTranslationReviewApproval(receipt, frozen),
    recordTranslationReviewApproval({ ...receipt, approvedByParticipantId: "another" }, frozen),
  ]);
  assert.deepEqual(await readRuntimeTranslationReviewApprovals(current.published), [{ approval: receipt, batch: frozen }]);
  const approvedContext = await mergeFrozenRuntimeReviews(noApprovals, current, []);
  const approved = observeLocaleTranslationReview(approvedContext, current);
  assert.equal(planReviewedWebUiPublication(current, approvedContext, approved)?.plan.eligibleCount, 2);
  assert.equal(discoverRuntimeTranslationReviews(current, prior, approved).batches.length, 0);
  assert.deepEqual(current.published.messages, messages({}));

  const changedPackage = { ...current, packaged: messages({ ...pkg, a: "Otro título" }) };
  const changedEnglish = {
    ...current, catalogs: input({ ...english, a: "A changed page" }, pkg, {}).catalogs,
  };
  for (const changed of [changedPackage, changedEnglish]) {
    const observed = observeLocaleTranslationReview(approvedContext, changed);
    assert.ok(observed.every(({ entry }) => entry.state === "blocked"));
    assert.equal(planReviewedWebUiPublication(changed, approvedContext, observed)?.plan.planToken, null);
  }
  const edited = { ...current, published: { ...current.published, revision: 2, messages: messages({ a: "Corrección manual" }) } };
  const editedObserved = observeLocaleTranslationReview(approvedContext, edited);
  assert.ok(editedObserved.every(({ entry }) => entry.state === "blocked"));
  assert.equal(planReviewedWebUiPublication(edited, approvedContext, editedObserved)?.plan.planToken, null);
  const executed = {
    ...current,
    published: {
      ...current.published,
      revision: 2,
      messages: messages(pkg),
      sourceFingerprintsByPath: { "navigation.a": hash(english.a), "navigation.b": hash(english.b) },
      appliedTranslationReviewKeys: approved.map(({ operationKey }) => operationKey!),
    },
  };
  assert.ok(observeLocaleTranslationReview(approvedContext, executed).every(({ entry }) => entry.state === "completed"));
  const replay = { ...current, published: { ...executed.published, revision: 3, messages: messages({}) } };
  assert.ok(observeLocaleTranslationReview(approvedContext, replay).every(({ entry }) => entry.state === "blocked"));
});
