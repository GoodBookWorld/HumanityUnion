/**
 * Canonical knowledge sentences and the selected publication of those corrections.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { normalizeLanguageRegistryLocaleKey, type WebUiMessageTree } from "@hu/types";

import { classifyKnowledgeTranslationLeaves } from "../../../src/modules/lifecycle-ai/knowledge-statement-localization.js";
import { knowledgeLocalizationEnglishLeaves } from "../../../src/modules/lifecycle-ai/platform-knowledge/localization-answer-key-manifest.js";
import {
  createLanguageRegistryRecord,
  ensureLanguageRegistrySeeded,
  resetLanguageRegistryStoreForTests,
  setLanguageRegistryForceMemoryForTests,
} from "../../../src/modules/language/index.js";
import {
  assistantLocalizationSourceFingerprint,
  listApprovedAssistantLocalizationKeys,
} from "../../../src/modules/web-ui-message-packs/assistant-localization-scope.js";
import { flattenWebUiCatalogLeaves } from "../../../src/modules/web-ui-message-packs/web-ui-catalog-parity.js";
import { upsertWebUiMessagePackMemory } from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.memory.store.js";
import {
  resetWebUiMessagePackStoreForTests,
  setWebUiMessagePackForceMemoryForTests,
  upsertWebUiMessagePack,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.repository.js";
import {
  applyAdminUpdateSelectedWebUiFromPackaged,
  setWebUiMessagePackAdminAssertOverrideForTests,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.service.js";
import { loadBundledEnglishWebUiMessagePack } from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.validate.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../../..");
const LOCALES = ["uk", "ar", "he", "de", "es", "fr", "pt", "ka", "zh-Hant"] as const;
const CORRECTION_KEYS = [
  "platformKnowledge.coverage.membership.alias.1",
  "platformKnowledge.coverage.membership.alias.2",
  "platformKnowledge.coverage.membership.alias.3",
  "platformKnowledge.coverage.membership.alias.4",
  "platformKnowledge.coverage.account_access.register.step.0",
  "platformKnowledge.coverage.account_access.sign_in.step.0",
] as const;
const LANGUAGE_ADMIN_KEYS = [
  "languageAdmin.downloadPublishedCatalog",
  "languageAdmin.publishedCatalogMissing",
  "languageAdmin.verifiedAgainstCurrentEnglishSource",
  "languageAdmin.languageNeutralReviewRequired",
] as const;
const PRIOR_UK = {
  "platformKnowledge.coverage.membership.alias.1": "стати учасником",
  "platformKnowledge.coverage.membership.alias.2": "внесок за членство",
  "platformKnowledge.coverage.membership.alias.3": "значок члена",
  "platformKnowledge.coverage.account_access.register.step.0":
    "Відкрийте «Створити обліковий запис» за адресою /register.",
  "platformKnowledge.coverage.account_access.sign_in.step.0": "Відкрийте Увійти на /login.",
} as const;
const PRIOR_ENGLISH = {
  "platformKnowledge.coverage.membership.alias.1": "become a member",
  "platformKnowledge.coverage.membership.alias.2": "membership contribution",
  "platformKnowledge.coverage.membership.alias.3": "member badge",
  "platformKnowledge.coverage.account_access.register.step.0": "Open Create account at /register.",
  "platformKnowledge.coverage.account_access.sign_in.step.0": "Open Log in at /login.",
} as const;
const SENTINEL_KEY = "a11y.skipToMainContent";
const SENTINEL_FINGERPRINT = "sentinel-unrelated-fingerprint";

function flat(tree: unknown): Record<string, string> {
  return Object.fromEntries(flattenWebUiCatalogLeaves(tree as WebUiMessageTree));
}

function readCatalog(kind: "web" | "api", locale: string): WebUiMessageTree {
  const relative =
    kind === "web"
      ? `apps/web/src/features/i18n/messages/${locale}.json`
      : `apps/api/assets/packaged-web-ui-catalogs/${locale}.json`;
  return JSON.parse(readFileSync(path.join(repoRoot, relative), "utf8")) as WebUiMessageTree;
}

function deleteLeaf(tree: WebUiMessageTree, dotted: string): void {
  const parts = dotted.split(".");
  let current: unknown = tree;
  for (let index = 0; index < parts.length - 1; index += 1) {
    if (current == null || typeof current !== "object" || Array.isArray(current)) return;
    current = (current as Record<string, unknown>)[parts[index] ?? ""];
  }
  if (current != null && typeof current === "object" && !Array.isArray(current)) {
    delete (current as Record<string, unknown>)[parts[parts.length - 1] ?? ""];
  }
}

function publicationKeys(locale: string): string[] {
  if (locale === "uk") return [...CORRECTION_KEYS];
  const english = flat(loadBundledEnglishWebUiMessagePack());
  return [
    ...listApprovedAssistantLocalizationKeys(Object.keys(english)),
    ...LANGUAGE_ADMIN_KEYS,
  ];
}

describe("canonical knowledge catalog synchronization", () => {
  beforeEach(async () => {
    setWebUiMessagePackForceMemoryForTests(true);
    resetWebUiMessagePackStoreForTests();
    setLanguageRegistryForceMemoryForTests(true);
    resetLanguageRegistryStoreForTests();
    await ensureLanguageRegistrySeeded();
    setWebUiMessagePackAdminAssertOverrideForTests(async (userId) => ({
      userId,
      participantId: "participant-admin-knowledge-sync",
    }));
    for (const locale of ["he", "de", "es", "fr", "pt", "ka"] as const) {
      await createLanguageRegistryRecord({
        locale,
        englishName: locale,
        nativeName: locale,
        textDirection: locale === "he" ? "rtl" : "ltr",
        fallbackLocale: "en",
        enabled: false,
        contentTranslationEnabled: false,
        searchEnabled: false,
        seoIndexingEnabled: false,
        pwaPersistedReadingEnabled: false,
        uiTranslationStatus: "none",
      });
    }
  });

  afterEach(() => {
    setWebUiMessagePackAdminAssertOverrideForTests(null);
    setWebUiMessagePackForceMemoryForTests(false);
    setLanguageRegistryForceMemoryForTests(false);
  });

  it("matches every registered knowledge sentence and keeps catalog parity at 6861 leaves", () => {
    const registered = knowledgeLocalizationEnglishLeaves();
    const english = flat(readCatalog("web", "en"));
    assert.equal(Object.keys(registered).length, 763);
    const mismatched = Object.entries(registered)
      .filter(([key, value]) => english[key] !== value)
      .map(([key]) => key);
    assert.deepEqual(mismatched, []);
    for (const locale of ["en", ...LOCALES]) {
      const web = readFileSync(
        path.join(repoRoot, `apps/web/src/features/i18n/messages/${locale}.json`),
      );
      const api = readFileSync(
        path.join(repoRoot, `apps/api/assets/packaged-web-ui-catalogs/${locale}.json`),
      );
      assert.equal(web.equals(api), true, locale);
      const leaves = flat(JSON.parse(web.toString("utf8")));
      assert.equal(Object.keys(leaves).length, 6861, locale);
      const missing = Object.keys(english).filter((key) => leaves[key] == null);
      assert.deepEqual(missing, [], locale);
    }
  });

  it("publishes the Ukrainian corrections without changing unrelated values or fingerprints", async () => {
    const packaged = readCatalog("api", "uk");
    const before = structuredClone(packaged);
    for (const [key, value] of Object.entries(PRIOR_UK)) {
      const parts = key.split(".");
      let cursor: Record<string, unknown> = before as unknown as Record<string, unknown>;
      for (const part of parts.slice(0, -1)) {
        cursor = cursor[part] as Record<string, unknown>;
      }
      cursor[parts[parts.length - 1] ?? ""] = value;
    }
    deleteLeaf(before, "platformKnowledge.coverage.membership.alias.4");
    const registered = knowledgeLocalizationEnglishLeaves();
    const beforeFlat = flat(before);
    const fingerprints: Record<string, string> = { [SENTINEL_KEY]: SENTINEL_FINGERPRINT };
    for (const [key, english] of Object.entries(registered)) {
      if (beforeFlat[key] == null) continue;
      const prior = PRIOR_ENGLISH[key as keyof typeof PRIOR_ENGLISH];
      fingerprints[key] = assistantLocalizationSourceFingerprint(key, prior ?? english);
    }
    await upsertWebUiMessagePack({
      locale: "uk",
      status: "published",
      messages: before,
      sourceNote: "revision-18-fixture",
      sourceFingerprintsByPath: fingerprints,
    });
    const packagedFlat = flat(packaged);
    const result = await applyAdminUpdateSelectedWebUiFromPackaged({
      actorUserId: "admin-knowledge-sync",
      locale: "uk",
      body: {
        expectedRevision: 1,
        updates: CORRECTION_KEYS.map((key) => ({
          path: key,
          existingValue: beforeFlat[key] ?? "",
          proposedValue: packagedFlat[key] ?? "",
        })),
      },
    });
    assert.equal(result.updatedKeyCount, 6);
    assert.equal(result.pack.revision, 2);
    assert.equal(result.pack.status, "published");
    const after = flat(result.pack.messages);
    assert.equal(Object.keys(after).length, 6861);
    for (const [key, value] of Object.entries(beforeFlat)) {
      if ((CORRECTION_KEYS as readonly string[]).includes(key)) continue;
      assert.equal(after[key], value, key);
    }
    for (const key of CORRECTION_KEYS) {
      assert.equal(after[key], packagedFlat[key], key);
    }
    const storedFingerprints = result.pack.sourceFingerprintsByPath ?? {};
    assert.equal(storedFingerprints[SENTINEL_KEY], SENTINEL_FINGERPRINT);
    for (const [key, english] of Object.entries(registered)) {
      if ((CORRECTION_KEYS as readonly string[]).includes(key)) {
        assert.equal(
          storedFingerprints[key],
          assistantLocalizationSourceFingerprint(key, english),
          key,
        );
        continue;
      }
      if (fingerprints[key] != null) {
        assert.equal(storedFingerprints[key], fingerprints[key], key);
      }
    }
    const counts = classifyKnowledgeTranslationLeaves({
      published: { locale: "uk", values: after, fingerprints: storedFingerprints },
    });
    assert.deepEqual(counts, { missing: 0, stale: 0, current: 763 });
  });

  it("classifies every locale as current after selected publication", async () => {
    const registered = knowledgeLocalizationEnglishLeaves();
    for (const locale of LOCALES) {
      const packaged = readCatalog("api", locale);
      const keys = publicationKeys(locale);
      assert.equal(keys.length, locale === "uk" ? 6 : 944, locale);
      const before = structuredClone(packaged);
      for (const key of keys) deleteLeaf(before, key);
      const beforeFlat = flat(before);
      const fingerprints: Record<string, string> = { [SENTINEL_KEY]: SENTINEL_FINGERPRINT };
      for (const [key, english] of Object.entries(registered)) {
        if (beforeFlat[key] == null) continue;
        fingerprints[key] = assistantLocalizationSourceFingerprint(key, english);
      }
      upsertWebUiMessagePackMemory(
        {
          packId: `pack-${locale}`,
          locale,
          revision: 1,
          status: "published",
          messages: before,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          updatedByParticipantId: null,
          sourceNote: "pre-publication-fixture",
          sourceFingerprintsByPath: fingerprints,
        },
        normalizeLanguageRegistryLocaleKey(locale),
      );
      const englishFlat = flat(loadBundledEnglishWebUiMessagePack());
      const packagedFlat = flat(packaged);
      const sourceReviews = keys.flatMap((key) => {
        const value = packagedFlat[key];
        const english = englishFlat[key];
        if (typeof value !== "string" || value !== english) return [];
        return [
          {
            locale,
            path: key,
            value,
            sourceFingerprint: assistantLocalizationSourceFingerprint(key, english),
          },
        ];
      });
      const result = await applyAdminUpdateSelectedWebUiFromPackaged({
        actorUserId: "admin-knowledge-sync",
        locale,
        body: {
          expectedRevision: 1,
          updates: keys.map((key) => ({
            path: key,
            existingValue: beforeFlat[key] ?? "",
            proposedValue: packagedFlat[key] ?? "",
          })),
          sourceReviews,
        },
      });
      const after = flat(result.pack.messages);
      assert.equal(Object.keys(after).length, 6861, locale);
      assert.equal(result.pack.sourceFingerprintsByPath?.[SENTINEL_KEY], SENTINEL_FINGERPRINT);
      for (const [key, value] of Object.entries(beforeFlat)) {
        assert.equal(after[key], value, `${locale} ${key}`);
      }
      const counts = classifyKnowledgeTranslationLeaves({
        published: {
          locale,
          values: after,
          fingerprints: result.pack.sourceFingerprintsByPath ?? {},
        },
      });
      assert.deepEqual(counts, { missing: 0, stale: 0, current: 763 }, locale);
      resetWebUiMessagePackStoreForTests();
    }
  });
});
