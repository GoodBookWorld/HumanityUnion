/**
 * HU-AI-08C.3B.6C — published knowledge diagnostics read the published pack.
 * Memory repository only. No production publication and no live provider.
 */
process.env.NODE_TEST_ENV = "true";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import type { WebUiMessageTree } from "@hu/types";

import { setFindAuthUserByIdForTests } from "../../../src/modules/auth/auth-user.repository.js";
import type { AuthUserRecord } from "../../../src/modules/auth/auth-user.types.js";
import { AdministrationForbiddenError } from "../../../src/modules/administration/administration.errors.js";
import { getAssistantDiagnosticsAdminView } from "../../../src/modules/lifecycle-ai/assistant-admin.service.js";
import { setAssistantOperationalStoreModeForTests } from "../../../src/modules/lifecycle-ai/assistant-operational-store.js";
import { setPublishedKnowledgePackReaderForTests } from "../../../src/modules/lifecycle-ai/knowledge-statement-localization.js";
import { knowledgeLocalizationEnglishLeaves } from "../../../src/modules/lifecycle-ai/platform-knowledge/localization-answer-key-manifest.js";
import { assistantLocalizationSourceFingerprint } from "../../../src/modules/web-ui-message-packs/assistant-localization-scope.js";
import { flattenWebUiCatalogLeaves } from "../../../src/modules/web-ui-message-packs/web-ui-catalog-parity.js";
import { loadPackagedWebUiCatalog } from "../../../src/modules/web-ui-message-packs/packaged-web-ui-catalog.js";
import { describeStructureMismatch } from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.validate.js";
import {
  resetWebUiMessagePackStoreForTests,
  setWebUiMessagePackForceMemoryForTests,
  upsertWebUiMessagePack,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.repository.js";
import {
  applyAdminUpdateSelectedWebUiFromPackaged,
  setWebUiMessagePackAdminAssertOverrideForTests,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.service.js";
import {
  createLanguageRegistryRecord,
  ensureLanguageRegistrySeeded,
  resetLanguageRegistryStoreForTests,
  setLanguageRegistryForceMemoryForTests,
} from "../../../src/modules/language/index.js";
import { fingerprintWebUiEnglishLeaf } from "../../../src/modules/web-ui-message-packs/web-ui-draft-builder.js";

const ADMIN_ID = "admin-knowledge-diagnostics";

function user(role: "admin" | "member"): AuthUserRecord {
  return {
    userId: role === "admin" ? ADMIN_ID : "member-knowledge-diagnostics",
    email: `${role}@example.test`,
    passwordHash: "x",
    displayName: role,
    role,
    status: "active",
    memberId: role === "admin" ? ADMIN_ID : "member-knowledge-diagnostics",
    emailVerificationStatus: "verified",
    createdAt: "2026-11-29T00:00:00.000Z",
    updatedAt: "2026-11-29T00:00:00.000Z",
  };
}

function nest(flat: Readonly<Record<string, string>>): WebUiMessageTree {
  const root: Record<string, unknown> = {};
  for (const [pathKey, value] of Object.entries(flat)) {
    const parts = pathKey.split(".");
    let node = root;
    for (let index = 0; index < parts.length - 1; index += 1) {
      const part = parts[index] ?? "";
      const next = node[part];
      if (next == null || typeof next !== "object" || Array.isArray(next)) {
        node[part] = {};
      }
      node = node[part] as Record<string, unknown>;
    }
    const leaf = parts[parts.length - 1] ?? "";
    node[leaf] = value;
  }
  return root as WebUiMessageTree;
}

function registeredLeaves(): Readonly<Record<string, string>> {
  return knowledgeLocalizationEnglishLeaves();
}

async function inspect(locale?: string) {
  return getAssistantDiagnosticsAdminView({
    actorUserId: ADMIN_ID,
    locale,
  });
}

describe("assistant knowledge localization diagnostics", () => {
  beforeEach(() => {
    setAssistantOperationalStoreModeForTests("memory");
    setWebUiMessagePackForceMemoryForTests(true);
    resetWebUiMessagePackStoreForTests();
    setPublishedKnowledgePackReaderForTests(null);
    setFindAuthUserByIdForTests(async () => user("admin"));
  });

  afterEach(() => {
    setPublishedKnowledgePackReaderForTests(null);
    setWebUiMessagePackAdminAssertOverrideForTests(null);
    setWebUiMessagePackForceMemoryForTests(false);
    resetWebUiMessagePackStoreForTests();
    setLanguageRegistryForceMemoryForTests(false);
    resetLanguageRegistryStoreForTests();
    setFindAuthUserByIdForTests(null);
    setAssistantOperationalStoreModeForTests("auto");
  });

  it("does not invent missing counts when no locale is inspected", async () => {
    const view = await inspect();
    assert.equal(view.localization.status, "not_inspected");
    assert.equal(view.localization.locale, null);
    assert.equal(view.localization.published, false);
    assert.equal(view.localization.missingKeyCount, null);
    assert.equal(view.localization.staleKeyCount, null);
    assert.equal(view.localization.currentKeyCount, null);
    assert.equal(view.localization.answerKeyCount, Object.keys(registeredLeaves()).length);
  });

  it("treats English as the source locale", async () => {
    const leaves = registeredLeaves();
    const [key, english] = Object.entries(leaves)[0] ?? [];
    assert.ok(key && english);
    await upsertWebUiMessagePack({
      locale: "en",
      status: "published",
      messages: nest({ [key]: `${english} published` }),
      sourceFingerprintsByPath: {
        [key]: assistantLocalizationSourceFingerprint(key, english),
      },
    });
    const view = await inspect("EN");
    assert.equal(view.localization.locale, "en");
    assert.equal(view.localization.status, "source_locale");
    assert.equal(view.localization.published, false);
    assert.equal(view.localization.currentKeyCount, null);
    assert.equal(view.localization.missingKeyCount, null);
  });

  it("reports a missing published pack without reading packaged catalogs", async () => {
    const leaves = registeredLeaves();
    const packaged = loadPackagedWebUiCatalog("de");
    assert.ok(packaged);
    const packagedLeaves = flattenWebUiCatalogLeaves(packaged);
    const packagedKey = Object.keys(leaves).find((key) => packagedLeaves.get(key));
    assert.ok(packagedKey);
    assert.ok((packagedLeaves.get(packagedKey) ?? "").length > 0);
    const view = await inspect("de");
    assert.equal(view.localization.locale, "de");
    assert.equal(view.localization.status, "no_published_pack");
    assert.equal(view.localization.published, false);
    assert.equal(view.localization.currentKeyCount, 0);
    assert.equal(view.localization.staleKeyCount, 0);
    assert.equal(view.localization.missingKeyCount, Object.keys(leaves).length);
  });

  it("keeps a draft pack out of the current published count", async () => {
    const leaves = registeredLeaves();
    const [key, english] = Object.entries(leaves)[0] ?? [];
    assert.ok(key && english);
    await upsertWebUiMessagePack({
      locale: "de",
      status: "draft",
      messages: nest({ [key]: english }),
      sourceFingerprintsByPath: {
        [key]: assistantLocalizationSourceFingerprint(key, english),
      },
    });
    const unpublished = await inspect("de");
    assert.equal(unpublished.localization.status, "no_published_pack");
    assert.equal(unpublished.localization.published, false);
    assert.equal(unpublished.localization.currentKeyCount, 0);
    assert.equal(unpublished.localization.missingKeyCount, Object.keys(leaves).length);
  });

  it("counts a partial published pack and isolates locales", async () => {
    const leaves = registeredLeaves();
    const entries = Object.entries(leaves);
    const [key, english] = entries[0] ?? [];
    const fact = entries.find(([path]) => path.startsWith("platformKnowledge.fact."));
    assert.ok(key && english && fact);
    assert.equal(
      assistantLocalizationSourceFingerprint(fact[0], fact[1]),
      fingerprintWebUiEnglishLeaf(fact[1]),
    );
    await upsertWebUiMessagePack({
      locale: "de",
      status: "published",
      messages: nest({
        [key]: english,
        [fact[0]]: fact[1],
      }),
      sourceFingerprintsByPath: {
        [key]: assistantLocalizationSourceFingerprint(key, english),
        [fact[0]]: assistantLocalizationSourceFingerprint(fact[0], fact[1]),
      },
    });
    const german = await inspect("de");
    const french = await inspect("fr");
    assert.equal(german.localization.locale, "de");
    assert.equal(german.localization.status, "published");
    assert.equal(german.localization.published, true);
    assert.equal(german.localization.currentKeyCount, 2);
    assert.equal(german.localization.staleKeyCount, 0);
    assert.equal(german.localization.missingKeyCount, Object.keys(leaves).length - 2);
    assert.equal(french.localization.locale, "fr");
    assert.equal(french.localization.status, "no_published_pack");
    assert.equal(french.localization.published, false);
    assert.equal(french.localization.currentKeyCount, 0);
  });

  it("counts a stale fingerprint separately from a verified language-neutral value", async () => {
    const leaves = registeredLeaves();
    const [currentKey, currentEnglish] = Object.entries(leaves)[0] ?? [];
    const [staleKey, staleEnglish] = Object.entries(leaves)[1] ?? [];
    assert.ok(currentKey && currentEnglish && staleKey && staleEnglish);
    await upsertWebUiMessagePack({
      locale: "he",
      status: "published",
      messages: nest({
        [currentKey]: currentEnglish,
        [staleKey]: staleEnglish,
      }),
      sourceFingerprintsByPath: {
        [currentKey]: assistantLocalizationSourceFingerprint(currentKey, currentEnglish),
        [staleKey]: "stale-fingerprint",
      },
    });
    const view = await inspect("he");
    assert.equal(view.localization.locale, "he");
    assert.equal(view.localization.status, "published");
    assert.equal(view.localization.published, true);
    assert.equal(view.localization.currentKeyCount, 1);
    assert.equal(view.localization.staleKeyCount, 1);
    assert.equal(view.localization.missingKeyCount, Object.keys(leaves).length - 2);
  });

  it("counts a fully published structurally valid pack as current", async () => {
    const leaves = registeredLeaves();
    const packaged = loadPackagedWebUiCatalog("ar");
    assert.ok(packaged);
    const packagedLeaves = flattenWebUiCatalogLeaves(packaged);
    const values: Record<string, string> = {};
    const fingerprints: Record<string, string> = {};
    const absentFromCatalog: string[] = [];
    let translated = 0;
    for (const [key, english] of Object.entries(leaves)) {
      const value = packagedLeaves.get(key);
      if (typeof value !== "string") {
        absentFromCatalog.push(key);
        continue;
      }
      assert.equal(describeStructureMismatch(english, value), null, key);
      values[key] = value;
      fingerprints[key] = assistantLocalizationSourceFingerprint(key, english);
      if (value !== english) translated += 1;
    }
    assert.deepEqual(absentFromCatalog, ["platformKnowledge.coverage.membership.alias.4"]);
    assert.ok(translated > 0);
    await upsertWebUiMessagePack({
      locale: "ar",
      status: "published",
      messages: nest(values),
      sourceFingerprintsByPath: fingerprints,
    });
    const view = await inspect("ar");
    assert.equal(view.localization.status, "published");
    assert.equal(view.localization.published, true);
    assert.equal(view.localization.locale, "ar");
    assert.equal(view.localization.currentKeyCount, Object.keys(leaves).length - absentFromCatalog.length);
    assert.equal(view.localization.staleKeyCount, 0);
    assert.equal(view.localization.missingKeyCount, absentFromCatalog.length);
  });

  it("reads a future locale from the published repository", async () => {
    const [key, english] = Object.entries(registeredLeaves())[0] ?? [];
    assert.ok(key && english);
    await upsertWebUiMessagePack({
      locale: "zz-KnowledgeFuture",
      status: "published",
      messages: nest({ [key]: english }),
      sourceFingerprintsByPath: {
        [key]: assistantLocalizationSourceFingerprint(key, english),
      },
    });
    const view = await inspect("zz-KnowledgeFuture");
    assert.equal(view.localization.locale, "zz-KnowledgeFuture");
    assert.equal(view.localization.status, "published");
    assert.equal(view.localization.published, true);
    assert.equal(view.localization.currentKeyCount, 1);
  });

  it("distinguishes a repository read failure from verified missing translations", async () => {
    setPublishedKnowledgePackReaderForTests(async () => {
      throw new Error("published catalog repository unavailable");
    });
    const view = await inspect("de");
    assert.equal(view.localization.status, "unavailable");
    assert.equal(view.localization.locale, "de");
    assert.equal(view.localization.published, false);
    assert.equal(view.localization.missingKeyCount, null);
    assert.equal(view.localization.staleKeyCount, null);
    assert.equal(view.localization.currentKeyCount, null);
    assert.equal(JSON.stringify(view).includes("published catalog repository unavailable"), false);
  });

  it("rejects a non-administrator before reading packs", async () => {
    setFindAuthUserByIdForTests(async () => user("member"));
    await assert.rejects(
      () => getAssistantDiagnosticsAdminView({ actorUserId: "member-knowledge-diagnostics", locale: "de" }),
      (error: unknown) => error instanceof AdministrationForbiddenError,
    );
  });

  it("reflects the next read after the selected publication mechanism publishes a translation", async () => {
    setLanguageRegistryForceMemoryForTests(true);
    resetLanguageRegistryStoreForTests();
    await ensureLanguageRegistrySeeded();
    await createLanguageRegistryRecord({
      locale: "de",
      englishName: "German",
      nativeName: "Deutsch",
      textDirection: "ltr",
      fallbackLocale: "en",
      enabled: false,
      contentTranslationEnabled: false,
      searchEnabled: false,
      seoIndexingEnabled: false,
      pwaPersistedReadingEnabled: false,
      uiTranslationStatus: "none",
    });
    setWebUiMessagePackAdminAssertOverrideForTests(async (userId) => ({
      userId,
      participantId: ADMIN_ID,
    }));
    const leaves = registeredLeaves();
    const packaged = loadPackagedWebUiCatalog("de");
    assert.ok(packaged);
    const packagedLeaves = flattenWebUiCatalogLeaves(packaged);
    const selected = Object.entries(leaves).find(([key, english]) => {
      const value = packagedLeaves.get(key);
      return typeof value === "string" && value !== english && describeStructureMismatch(english, value) == null;
    });
    assert.ok(selected);
    const [key, english] = selected;
    const proposed = packagedLeaves.get(key) ?? "";
    await upsertWebUiMessagePack({
      locale: "de",
      status: "published",
      messages: { common: { language: "Sprache" } },
      sourceNote: "seed",
    });
    const before = await inspect("de");
    assert.equal(before.localization.status, "published");
    assert.equal(before.localization.currentKeyCount, 0);
    const applied = await applyAdminUpdateSelectedWebUiFromPackaged({
      actorUserId: ADMIN_ID,
      locale: "de",
      body: {
        expectedRevision: 1,
        updates: [{ path: key, existingValue: "", proposedValue: proposed }],
      },
    });
    assert.equal(applied.pack.status, "published");
    assert.equal(applied.updatedKeyCount, 1);
    const after = await inspect("de");
    assert.equal(after.localization.status, "published");
    assert.equal(after.localization.published, true);
    assert.equal(after.localization.currentKeyCount, 1);
    assert.equal(after.localization.staleKeyCount, 0);
    assert.equal(after.localization.missingKeyCount, Object.keys(leaves).length - 1);
    assert.equal(
      applied.pack.sourceFingerprintsByPath?.[key],
      assistantLocalizationSourceFingerprint(key, english),
    );
  });
});
