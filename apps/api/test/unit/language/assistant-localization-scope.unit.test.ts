/**
 * HU-AI-08C.3B.2 — scoped Assistant localization preparation.
 * Mock provider only. No publication and no live translation.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  isRtlLanguageCode,
  type TranslationProviderId,
  type WebUiMessageTree,
} from "@hu/types";

import { resolveAssistanceTextDirection } from "../../../src/modules/lifecycle-ai/external-assistance-response-contract.js";
import type {
  TranslationProviderRequest,
  TranslationProviderResult,
} from "../../../src/modules/language/translation-provider.js";
import {
  ASSISTANT_PRESERVED_TRANSLATION_KEY,
  assistantLocalizationSourceFingerprint,
  classifyAssistantLocalizationLeaf,
  listApprovedAssistantLocalizationKeys,
} from "../../../src/modules/web-ui-message-packs/assistant-localization-scope.js";
import {
  parseWebUiPublishedPackSnapshot,
  runWebUiMissingOnlyCatalogBuilder,
} from "../../../src/modules/web-ui-message-packs/web-ui-missing-only-catalog-builder.js";
import {
  collectStringPaths,
  describeStructureMismatch,
  loadBundledEnglishWebUiMessagePack,
  readWebUiStringLeaf,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.validate.js";
import {
  protectWebUiMessageForProvider,
  restoreWebUiMessageFromProvider,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-structure-protect.js";
import {
  createLanguageRegistryRecord,
  ensureLanguageRegistrySeeded,
  resetLanguageRegistryStoreForTests,
  setLanguageRegistryForceMemoryForTests,
} from "../../../src/modules/language/index.js";
import {
  resetPackagedWebUiCatalogIndexForTests,
  setPackagedWebUiCatalogsDirForTests,
} from "../../../src/modules/web-ui-message-packs/packaged-web-ui-catalog.js";
import {
  getPublishedWebUiMessagePackByLocale,
  resetWebUiMessagePackStoreForTests,
  setWebUiMessagePackForceMemoryForTests,
  upsertWebUiMessagePack,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.repository.js";
import {
  applyAdminUpdateSelectedWebUiFromPackaged,
  previewAdminUpdateSelectedWebUiFromPackaged,
  setWebUiMessagePackAdminAssertOverrideForTests,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.service.js";

const LOCALE = "zz-Asst08";
const INTRO = "assistantAdmin.diagnostics.intro";

function leaves(messages: WebUiMessageTree): string[] {
  return collectStringPaths(messages as never);
}

function translatingEcho(request: TranslationProviderRequest): TranslationProviderResult {
  const parsed = JSON.parse(request.text) as Record<string, unknown>;
  return {
    translatedText: JSON.stringify(
      Object.fromEntries(
        Object.entries(parsed).map(([key, value]) => {
          if (!Array.isArray(value)) {
            return [key, value];
          }
          return [key, value.map((span) => (typeof span === "string" ? `¡${span}` : span))];
        }),
      ),
    ),
    providerId: "deterministic" as TranslationProviderId,
    isPlaceholder: false,
  };
}

describe("Assistant localization scope", () => {
  it("lists the 940 approved keys and keeps the restored membership alias mapping", () => {
    const english = loadBundledEnglishWebUiMessagePack();
    const keys = listApprovedAssistantLocalizationKeys(leaves(english));
    assert.equal(keys.length, 940);
    assert.equal(keys.includes("assistantAdmin.diagnostics.localeLabel"), true);
    assert.equal(keys.includes("assistantAdmin.diagnostics.inspectLocale"), true);
    assert.equal(keys.includes("assistantAdmin.diagnostics.localizationLocale"), true);
    assert.equal(keys.includes("assistantAdmin.diagnostics.localizationUnavailable"), true);
    assert.equal(keys.includes("assistantAdmin.diagnostics.localizationNoPublishedPack"), true);
    assert.equal(keys.includes("assistantAdmin.diagnostics.localizationSourceLocale"), true);
    assert.equal(keys.includes("languageAdmin.downloadPublishedCatalog"), false);
    assert.equal(keys.includes("languageAdmin.publishedCatalogMissing"), false);
    assert.equal(keys.includes("languageAdmin.verifiedAgainstCurrentEnglishSource"), false);
    assert.equal(keys.includes("languageAdmin.languageNeutralReviewRequired"), false);
    assert.equal(keys.includes("platformKnowledge.coverage.membership.alias.4"), true);
    assert.equal(
      readWebUiStringLeaf(english, "platformKnowledge.coverage.membership.alias.0"),
      "membership application",
    );
    assert.equal(
      readWebUiStringLeaf(english, "platformKnowledge.coverage.membership.alias.1"),
      "apply for membership",
    );
    assert.equal(
      readWebUiStringLeaf(english, "platformKnowledge.coverage.membership.alias.2"),
      "become a member",
    );
    assert.equal(
      readWebUiStringLeaf(english, "platformKnowledge.coverage.membership.alias.3"),
      "membership contribution",
    );
    assert.equal(
      readWebUiStringLeaf(english, "platformKnowledge.coverage.membership.alias.4"),
      "member badge",
    );
    assert.equal(keys.includes(ASSISTANT_PRESERVED_TRANSLATION_KEY), true);
    assert.equal(keys.includes("initiativeExperience.assistant.surfaces.workspace.greeting"), false);
    assert.equal(keys.includes(INTRO), true);
  });

  it("masks internal routes and rejects a translated path", () => {
    const english = "Open Create account at /register. Then read /blog/{slug}.";
    const protectedMessage = protectWebUiMessageForProvider(english);
    assert.equal(protectedMessage.text.includes("/register"), false);
    assert.equal(protectedMessage.text.includes("/blog"), false);
    assert.equal(protectedMessage.text.includes("{slug}"), false);
    assert.equal(restoreWebUiMessageFromProvider(protectedMessage.text, english), english);
    assert.equal(
      describeStructureMismatch(english, "افتح الحساب في /registro. ثم اقرأ /blog/{slug}."),
      "route path differs",
    );
    assert.equal(
      describeStructureMismatch(english, "افتح الحساب في /register. ثم اقرأ /blog/{slug}."),
      null,
    );
    assert.equal(describeStructureMismatch("Use and/or carefully.", "استخدم and/or بعناية."), null);
  });

  it("classifies English copies, valid translations, stale fingerprints, and gaps", () => {
    const english = "Open /membership.";
    const key = "platformKnowledge.membership.apply";
    const fingerprint = assistantLocalizationSourceFingerprint(key, english);
    assert.equal(
      classifyAssistantLocalizationLeaf({ key, english, value: undefined, fingerprint: undefined }),
      "missing",
    );
    assert.equal(
      classifyAssistantLocalizationLeaf({ key, english, value: english, fingerprint: undefined }),
      "english_source_copy",
    );
    assert.equal(
      classifyAssistantLocalizationLeaf({ key, english, value: "افتح /membership.", fingerprint }),
      "existing_valid",
    );
    assert.equal(
      classifyAssistantLocalizationLeaf({
        key,
        english,
        value: "افتح /membership.",
        fingerprint: undefined,
      }),
      "fingerprint_gap",
    );
    assert.equal(
      classifyAssistantLocalizationLeaf({ key, english, value: "افتح /membership.", fingerprint: "stale" }),
      "stale",
    );
    assert.equal(
      classifyAssistantLocalizationLeaf({
        key,
        english,
        value: "افتح /registro.",
        fingerprint,
      }),
      "stale",
    );
  });

  it("dry-run selects only scoped keys that need translation", async () => {
    const english = loadBundledEnglishWebUiMessagePack();
    const approved = listApprovedAssistantLocalizationKeys(leaves(english));
    const preserved = readWebUiStringLeaf(english, ASSISTANT_PRESERVED_TRANSLATION_KEY)!;
    const messages = structuredClone(english) as WebUiMessageTree;
    const preservedParent = messages as {
      workspace: {
        publishingPage: { editor: { helpers: { editorialNotInserted: string } } };
      };
    };
    preservedParent.workspace.publishingPage.editor.helpers.editorialNotInserted =
      "ملاحظة محفوظة بجانب المقال.";
    const outRoot = mkdtempSync(path.join(tmpdir(), "hu-assistant-scope-"));
    let calls = 0;
    const result = await runWebUiMissingOnlyCatalogBuilder({
      locale: "eo",
      englishName: "Esperanto",
      nativeName: "Esperanto",
      textDirection: "ltr",
      publishedRevision: 4,
      existingPack: { locale: "eo", revision: 4, messages },
      includePaths: approved,
      outRoot,
      log: () => undefined,
      translator: async () => {
        calls += 1;
        throw new Error("provider called");
      },
    });
    assert.equal(calls, 0);
    assert.equal(result.mode, "dry-run");
    assert.equal(result.providerCalls, 0);
    assert.equal(result.missingKeyCount, 939);
    assert.equal(result.batchCount, 158);
    assert.ok(result.planPath);
    const plan = JSON.parse(readFileSync(result.planPath, "utf8")) as {
      missingPaths: string[];
      promptCharacters: number;
      sourceCharacters: number;
    };
    assert.equal(plan.missingPaths.includes(ASSISTANT_PRESERVED_TRANSLATION_KEY), false);
    assert.equal(plan.missingPaths.includes("initiativeExperience.assistant.surfaces.workspace.q1"), false);
    assert.equal(plan.missingPaths.includes(INTRO), true);
    assert.ok(plan.promptCharacters > plan.sourceCharacters);
    assert.equal(plan.sourceCharacters, 84914);
    assert.equal(preserved.length > 0, true);
    rmSync(outRoot, { recursive: true, force: true });
  });

  it("scoped execute replaces an English copy and leaves other leaves unchanged", async () => {
    const english = "Open Membership at /membership.";
    const fixture: WebUiMessageTree = {
      common: { save: "Save", cancel: "Cancel" },
      assistantAdmin: {
        diagnostics: { intro: english },
      },
      workspace: { drafts: { heading: "KEEP" } },
    };
    const outRoot = mkdtempSync(path.join(tmpdir(), "hu-assistant-exec-"));
    const requested: string[] = [];
    const result = await runWebUiMissingOnlyCatalogBuilder({
      locale: "eo",
      englishName: "Esperanto",
      nativeName: "Esperanto",
      textDirection: "ltr",
      publishedRevision: 1,
      existingPack: { locale: "eo", revision: 1, messages: fixture },
      loadEnglishFoundation: () => fixture,
      includePaths: [INTRO],
      execute: true,
      env: { TRANSLATION_PROVIDER: "gemini" },
      outRoot,
      retryDelayMs: 0,
      log: () => undefined,
      translator: async (request) => {
        requested.push(...Object.keys(JSON.parse(request.text) as object));
        assert.equal(request.text.includes("/membership"), false);
        return translatingEcho(request);
      },
    });
    assert.deepEqual(requested, [INTRO]);
    assert.equal(result.missingKeyCount, 1);
    const artifact = JSON.parse(readFileSync(result.artifactPath!, "utf8")) as {
      messages: WebUiMessageTree;
    };
    assert.equal(readWebUiStringLeaf(artifact.messages, "common.save"), "Save");
    assert.equal(readWebUiStringLeaf(artifact.messages, "workspace.drafts.heading"), "KEEP");
    const intro = readWebUiStringLeaf(artifact.messages, INTRO)!;
    assert.match(intro, /\/membership/);
    assert.notEqual(intro, english);
    rmSync(outRoot, { recursive: true, force: true });
  });

  it("classifies fingerprints loaded from a published catalog export", async () => {
    const intro = "Policy on this page is read-only.";
    const note = "This note stays beside the article.";
    const unavailable = "Unavailable";
    const saved = "Saved";
    const notRecorded = "Not recorded";
    const unavailableKey = "assistantAdmin.diagnostics.unavailable";
    const savedKey = "assistantAdmin.diagnostics.saved";
    const missingKey = "assistantAdmin.diagnostics.notRecorded";
    const english: WebUiMessageTree = {
      common: { save: "Save", cancel: "Cancel" },
      assistantAdmin: {
        diagnostics: { intro, unavailable, saved, notRecorded },
      },
      workspace: {
        publishingPage: { editor: { helpers: { editorialNotInserted: note } } },
      },
    };
    const published = {
      locale: "uk",
      status: "published" as const,
      revision: 3,
      messages: {
        common: { save: "Зберегти", cancel: "Скасувати" },
        assistantAdmin: {
          diagnostics: {
            intro: "Політика лише для читання.",
            unavailable,
            saved: "Збережено",
          },
        },
        workspace: {
          publishingPage: {
            editor: {
              helpers: { editorialNotInserted: "Ця примітка лишається поруч зі статтею." },
            },
          },
        },
      },
      sourceFingerprintsByPath: {
        [INTRO]: assistantLocalizationSourceFingerprint(INTRO, intro),
        [savedKey]: "stale-fingerprint",
      },
    };
    assert.equal(
      classifyAssistantLocalizationLeaf({
        key: ASSISTANT_PRESERVED_TRANSLATION_KEY,
        english: note,
        value: "Ця примітка лишається поруч зі статтею.",
        fingerprint: undefined,
      }),
      "fingerprint_gap",
    );
    const dir = mkdtempSync(path.join(tmpdir(), "hu-uk-published-"));
    const filePath = path.join(dir, "web-ui-uk-published.json");
    writeFileSync(filePath, JSON.stringify(published));
    const parsed = parseWebUiPublishedPackSnapshot(
      JSON.parse(readFileSync(filePath, "utf8")),
      "uk",
    );
    assert.equal(parsed.sourceFingerprintsByPath?.[unavailableKey], undefined);
    assert.equal(parsed.sourceFingerprintsByPath?.[missingKey], undefined);
    const outRoot = mkdtempSync(path.join(tmpdir(), "hu-uk-scope-"));
    const result = await runWebUiMissingOnlyCatalogBuilder({
      locale: "uk",
      englishName: "Ukrainian",
      nativeName: "Українська",
      textDirection: "ltr",
      existingPackPath: filePath,
      loadEnglishFoundation: () => english,
      includePaths: [INTRO, unavailableKey, savedKey, missingKey, ASSISTANT_PRESERVED_TRANSLATION_KEY],
      execute: true,
      env: { TRANSLATION_PROVIDER: "gemini" },
      outRoot,
      retryDelayMs: 0,
      log: () => undefined,
      translator: async (request) => translatingEcho(request),
    });
    const plan = JSON.parse(readFileSync(result.planPath!, "utf8")) as { missingPaths: string[] };
    assert.deepEqual(
      [...plan.missingPaths].sort(),
      [missingKey, savedKey, unavailableKey].sort(),
    );
    const artifact = JSON.parse(readFileSync(result.artifactPath!, "utf8")) as {
      messages: WebUiMessageTree;
    };
    assert.equal(readWebUiStringLeaf(artifact.messages, "common.save"), "Зберегти");
    assert.equal(readWebUiStringLeaf(artifact.messages, "common.cancel"), "Скасувати");
    assert.equal(readWebUiStringLeaf(artifact.messages, INTRO), "Політика лише для читання.");
    assert.equal(
      readWebUiStringLeaf(artifact.messages, ASSISTANT_PRESERVED_TRANSLATION_KEY),
      "Ця примітка лишається поруч зі статтею.",
    );
    assert.notEqual(readWebUiStringLeaf(artifact.messages, missingKey), notRecorded);
    assert.equal(readWebUiStringLeaf(artifact.messages, "common.language"), undefined);
    rmSync(dir, { recursive: true, force: true });
    rmSync(outRoot, { recursive: true, force: true });
  });

  it("keeps Arabic and Hebrew RTL and a future locale LTR", () => {
    assert.equal(resolveAssistanceTextDirection("ar"), "rtl");
    assert.equal(resolveAssistanceTextDirection("he"), "rtl");
    assert.equal(isRtlLanguageCode("he"), true);
    assert.equal(resolveAssistanceTextDirection("eo"), "ltr");
  });
});

describe("selected publication fingerprints", () => {
  it("adds a translated key, stamps its fingerprint, and preserves other leaves", async () => {
    setWebUiMessagePackForceMemoryForTests(true);
    resetWebUiMessagePackStoreForTests();
    setLanguageRegistryForceMemoryForTests(true);
    resetLanguageRegistryStoreForTests();
    await ensureLanguageRegistrySeeded();
    await createLanguageRegistryRecord({
      locale: LOCALE,
      englishName: "Test",
      nativeName: "Test",
      textDirection: "rtl",
      fallbackLocale: "en",
      enabled: false,
      contentTranslationEnabled: false,
      searchEnabled: false,
      seoIndexingEnabled: false,
      pwaPersistedReadingEnabled: false,
      uiTranslationStatus: "none",
    });
    const english = loadBundledEnglishWebUiMessagePack();
    const introEnglish = readWebUiStringLeaf(english, INTRO)!;
    const dir = mkdtempSync(path.join(tmpdir(), "hu-assistant-pub-"));
    const packaged: WebUiMessageTree = {
      common: { save: "Save" },
      assistantAdmin: { diagnostics: { intro: "مقدمة للتشخيص." } },
    };
    writeFileSync(path.join(dir, `${LOCALE}.json`), JSON.stringify(packaged));
    setPackagedWebUiCatalogsDirForTests(dir);
    resetPackagedWebUiCatalogIndexForTests();
    setWebUiMessagePackAdminAssertOverrideForTests(async (userId) => ({
      userId,
      participantId: "participant-admin",
    }));
    try {
      await upsertWebUiMessagePack({
        locale: LOCALE,
        status: "published",
        messages: { common: { save: "KEEP" } },
        sourceNote: "seed",
        sourceFingerprintsByPath: { "common.save": "keep-me" },
      });
      const refused = await previewAdminUpdateSelectedWebUiFromPackaged({
        actorUserId: "admin-1",
        locale: LOCALE,
        body: { paths: ["common.cancel"] },
      });
      assert.match(refused.entries[0]?.errors.join(" ") ?? "", /Missing selected published value/);

      const added = await applyAdminUpdateSelectedWebUiFromPackaged({
        actorUserId: "admin-1",
        locale: LOCALE,
        body: {
          expectedRevision: 1,
          updates: [
            {
              path: INTRO,
              existingValue: "",
              proposedValue: "مقدمة للتشخيص.",
            },
          ],
        },
      });
      assert.equal(added.pack.status, "published");
      assert.equal(added.pack.revision, 2);
      assert.equal(readWebUiStringLeaf(added.pack.messages, "common.save"), "KEEP");
      assert.equal(readWebUiStringLeaf(added.pack.messages, INTRO), "مقدمة للتشخيص.");
      assert.equal(added.pack.sourceFingerprintsByPath?.["common.save"], "keep-me");
      assert.equal(
        added.pack.sourceFingerprintsByPath?.[INTRO],
        assistantLocalizationSourceFingerprint(INTRO, introEnglish),
      );
      const registryDirection = resolveAssistanceTextDirection("ar");
      assert.equal(registryDirection, "rtl");

      await assert.rejects(
        () =>
          applyAdminUpdateSelectedWebUiFromPackaged({
            actorUserId: "admin-1",
            locale: LOCALE,
            body: {
              expectedRevision: 2,
              updates: [
                {
                  path: INTRO,
                  existingValue: "مقدمة للتشخيص.",
                  proposedValue: "مقدمة للتشخيص.",
                },
              ],
            },
          }),
        /Selected value is unchanged/,
      );
    } finally {
      setWebUiMessagePackAdminAssertOverrideForTests(null);
      setPackagedWebUiCatalogsDirForTests(null);
      resetPackagedWebUiCatalogIndexForTests();
      rmSync(dir, { recursive: true, force: true });
    }
    const stored = await getPublishedWebUiMessagePackByLocale(LOCALE);
    assert.equal(stored?.status, "published");
    assert.equal(stored?.revision, 2);
  });
});
