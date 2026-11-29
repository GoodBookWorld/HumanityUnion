/**
 * HU-AI-08C.3B.3C.1 — a missing fingerprint cannot stamp an unchanged translation current.
 */
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import type { WebUiMessageTree } from "@hu/types";

import {
  createLanguageRegistryRecord,
  ensureLanguageRegistrySeeded,
  resetLanguageRegistryStoreForTests,
  setLanguageRegistryForceMemoryForTests,
} from "../../../src/modules/language/index.js";
import { assistantLocalizationSourceFingerprint } from "../../../src/modules/web-ui-message-packs/assistant-localization-scope.js";
import { planSelectedPackagedWebUiUpdates } from "../../../src/modules/web-ui-message-packs/plan-selected-packaged-web-ui-updates.js";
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
  setWebUiMessagePackAdminAssertOverrideForTests,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.service.js";
import {
  loadBundledEnglishWebUiMessagePack,
  readWebUiStringLeaf,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.validate.js";
import { WebUiMessagePackValidationError } from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.errors.js";

const LOCALE = "zz-FpSafe";
const SAVE = "common.save";
const CANCEL = "common.cancel";
const SUBTITLE = "auth.loginSubtitle";
const ROUTE = "platformKnowledge.coverage.account_access.register.step.0";
const NOTE = "workspace.publishingPage.editor.helpers.editorialNotInserted";

const english = loadBundledEnglishWebUiMessagePack();
const saveEnglish = readWebUiStringLeaf(english, SAVE)!;
const subtitleEnglish = readWebUiStringLeaf(english, SUBTITLE)!;
const routeEnglish = readWebUiStringLeaf(english, ROUTE)!;
const noteEnglish = readWebUiStringLeaf(english, NOTE)!;
const saveFingerprint = assistantLocalizationSourceFingerprint(SAVE, saveEnglish);
const subtitleFingerprint = assistantLocalizationSourceFingerprint(SUBTITLE, subtitleEnglish);
const noteFingerprint = assistantLocalizationSourceFingerprint(NOTE, noteEnglish);

function errorsOf(pathKey: string, result: ReturnType<typeof planSelectedPackagedWebUiUpdates>): string[] {
  return result.entries.find((entry) => entry.path === pathKey)?.errors.slice() ?? [];
}

function plan(input: {
  readonly published: WebUiMessageTree;
  readonly packaged: WebUiMessageTree;
  readonly paths: readonly string[];
  readonly fingerprints?: Readonly<Record<string, string>> | null;
  readonly reviews?: readonly {
    readonly locale: string;
    readonly path: string;
    readonly value: string;
    readonly sourceFingerprint: string;
  }[];
}) {
  return planSelectedPackagedWebUiUpdates({
    locale: LOCALE,
    paths: input.paths,
    published: input.published,
    packaged: input.packaged,
    sourceFingerprintsByPath: input.fingerprints ?? {},
    sourceReviews: input.reviews ?? [],
  });
}

describe("fingerprint publication safety", () => {
  it("blocks an unchanged unreviewed translation with a missing fingerprint", () => {
    const translation = "Зберегти";
    const result = plan({
      published: { common: { save: translation, cancel: "Скасувати" } },
      packaged: { common: { save: translation, cancel: "Скасувати" } },
      paths: [SAVE],
    });
    assert.match(
      errorsOf(SAVE, result).join(" "),
      /Fingerprint refresh requires review against the current English source/,
    );
    assert.equal(result.messages, null);
  });

  it("accepts an unchanged translation with review evidence for the current English source", () => {
    const translation = "Зберегти";
    const result = plan({
      published: { common: { save: translation } },
      packaged: { common: { save: translation } },
      paths: [SAVE],
      reviews: [
        {
          locale: LOCALE,
          path: SAVE,
          value: translation,
          sourceFingerprint: saveFingerprint,
        },
      ],
    });
    assert.deepEqual(errorsOf(SAVE, result), []);
    assert.equal(readWebUiStringLeaf(result.messages, SAVE), translation);
  });

  it("does not stamp a translation current after English wording changes with the same placeholders", () => {
    const translation = "Доступ до робочого простору {siteName}.";
    const previousEnglish = "Enter your {siteName} workspace.";
    const staleFingerprint = assistantLocalizationSourceFingerprint(SUBTITLE, previousEnglish);
    assert.equal(subtitleEnglish.includes("{siteName}"), true);
    assert.equal(previousEnglish.includes("{siteName}"), true);
    assert.notEqual(staleFingerprint, subtitleFingerprint);
    const blocked = plan({
      published: { auth: { loginSubtitle: translation } },
      packaged: { auth: { loginSubtitle: translation } },
      paths: [SUBTITLE],
      fingerprints: { [SUBTITLE]: staleFingerprint },
    });
    assert.match(
      errorsOf(SUBTITLE, blocked).join(" "),
      /Fingerprint refresh requires review against the current English source/,
    );
    assert.equal(blocked.messages, null);
    const outdated = plan({
      published: { auth: { loginSubtitle: translation } },
      packaged: { auth: { loginSubtitle: translation } },
      paths: [SUBTITLE],
      fingerprints: { [SUBTITLE]: staleFingerprint },
      reviews: [
        {
          locale: LOCALE,
          path: SUBTITLE,
          value: translation,
          sourceFingerprint: staleFingerprint,
        },
      ],
    });
    assert.match(
      errorsOf(SUBTITLE, outdated).join(" "),
      /Fingerprint review evidence does not match the current English source/,
    );
  });

  it("rejects mismatched review evidence and keeps a current fingerprint unchanged", () => {
    const translation = "Зберегти";
    const mismatched = plan({
      published: { common: { save: translation } },
      packaged: { common: { save: translation } },
      paths: [SAVE],
      reviews: [
        {
          locale: "de",
          path: SAVE,
          value: "Speichern",
          sourceFingerprint: "not-the-current-source",
        },
      ],
    });
    assert.match(
      errorsOf(SAVE, mismatched).join(" "),
      /Fingerprint review evidence does not match the current English source/,
    );
    const current = plan({
      published: { common: { save: translation, cancel: "Скасувати" } },
      packaged: { common: { save: translation, cancel: "Скасувати" } },
      paths: [SAVE],
      fingerprints: { [SAVE]: saveFingerprint, [CANCEL]: "leave-cancel" },
    });
    assert.deepEqual(errorsOf(SAVE, current), ["Selected value is unchanged."]);
    assert.equal(current.messages, null);
  });

  it("accepts a newly prepared translation and rejects a broken route or placeholder", () => {
    const prepared = plan({
      published: { common: { save: saveEnglish } },
      packaged: { common: { save: "Зберегти" } },
      paths: [SAVE],
    });
    assert.deepEqual(errorsOf(SAVE, prepared), []);
    assert.equal(readWebUiStringLeaf(prepared.messages, SAVE), "Зберегти");

    const route = plan({
      published: { platformKnowledge: { coverage: { account_access: { register: { step: { 0: routeEnglish } } } } } },
      packaged: {
        platformKnowledge: {
          coverage: {
            account_access: { register: { step: { 0: "Відкрийте обліковий запис на /registro." } } },
          },
        },
      },
      paths: [ROUTE],
    });
    assert.match(errorsOf(ROUTE, route).join(" "), /route path differs/);
    assert.equal(route.messages, null);

    const placeholder = plan({
      published: { auth: { loginSubtitle: subtitleEnglish } },
      packaged: { auth: { loginSubtitle: "Доступ до робочого простору." } },
      paths: [SUBTITLE],
    });
    assert.match(errorsOf(SUBTITLE, placeholder).join(" "), /Invalid placeholder set/);
    assert.equal(placeholder.messages, null);
  });

  it("keeps the publication note until it is reviewed against the current English source", () => {
    const translation = "Ця примітка лишається поруч зі статтею.";
    const noteTree: WebUiMessageTree = {
      workspace: {
        publishingPage: { editor: { helpers: { editorialNotInserted: translation } } },
      },
    };
    const blocked = plan({
      published: noteTree,
      packaged: noteTree,
      paths: [NOTE],
    });
    assert.match(
      errorsOf(NOTE, blocked).join(" "),
      /Fingerprint refresh requires review against the current English source/,
    );
    const reviewed = plan({
      published: noteTree,
      packaged: noteTree,
      paths: [NOTE],
      reviews: [
        {
          locale: LOCALE,
          path: NOTE,
          value: translation,
          sourceFingerprint: noteFingerprint,
        },
      ],
    });
    assert.deepEqual(errorsOf(NOTE, reviewed), []);
    assert.notEqual(translation, noteEnglish);
  });
});

describe("fingerprint publication writes", () => {
  beforeEach(async () => {
    setWebUiMessagePackForceMemoryForTests(true);
    resetWebUiMessagePackStoreForTests();
    setLanguageRegistryForceMemoryForTests(true);
    resetLanguageRegistryStoreForTests();
    await ensureLanguageRegistrySeeded();
    await createLanguageRegistryRecord({
      locale: LOCALE,
      englishName: "Fingerprint safety",
      nativeName: "Fingerprint safety",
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
      participantId: "participant-admin",
    }));
  });

  afterEach(() => {
    setWebUiMessagePackAdminAssertOverrideForTests(null);
    setPackagedWebUiCatalogsDirForTests(null);
    resetPackagedWebUiCatalogIndexForTests();
  });

  function usePackaged(tree: WebUiMessageTree): void {
    const dir = mkdtempSync(path.join(tmpdir(), "hu-fp-safe-"));
    writeFileSync(path.join(dir, `${LOCALE}.json`), JSON.stringify(tree));
    setPackagedWebUiCatalogsDirForTests(dir);
    resetPackagedWebUiCatalogIndexForTests();
  }

  it("does not write a missing fingerprint and stamps a reviewed or newly prepared value", async () => {
    const translation = "Зберегти";
    await upsertWebUiMessagePack({
      locale: LOCALE,
      status: "published",
      messages: { common: { save: translation, cancel: "Скасувати" } },
      sourceFingerprintsByPath: {},
    });
    usePackaged({ common: { save: translation, cancel: "Скасувати" } });
    await assert.rejects(
      () =>
        applyAdminUpdateSelectedWebUiFromPackaged({
          actorUserId: "admin-1",
          locale: LOCALE,
          body: {
            expectedRevision: 1,
            updates: [{ path: SAVE, existingValue: translation, proposedValue: translation }],
          },
        }),
      (error: unknown) => {
        assert.ok(error instanceof WebUiMessagePackValidationError);
        assert.match(error.message, new RegExp(`${SAVE}: Fingerprint refresh requires review`));
        return true;
      },
    );
    const blocked = await getPublishedWebUiMessagePackByLocale(LOCALE);
    assert.equal(blocked?.revision, 1);
    assert.equal(readWebUiStringLeaf(blocked?.messages, SAVE), translation);
    assert.equal(readWebUiStringLeaf(blocked?.messages, CANCEL), "Скасувати");
    assert.equal(blocked?.sourceFingerprintsByPath?.[SAVE], undefined);

    const reviewed = await applyAdminUpdateSelectedWebUiFromPackaged({
      actorUserId: "admin-1",
      locale: LOCALE,
      body: {
        expectedRevision: 1,
        updates: [{ path: SAVE, existingValue: translation, proposedValue: translation }],
        sourceReviews: [
          {
            locale: LOCALE,
            path: SAVE,
            value: translation,
            sourceFingerprint: saveFingerprint,
          },
        ],
      },
    });
    assert.equal(reviewed.pack.revision, 2);
    assert.equal(readWebUiStringLeaf(reviewed.pack.messages, SAVE), translation);
    assert.equal(readWebUiStringLeaf(reviewed.pack.messages, CANCEL), "Скасувати");
    assert.equal(reviewed.pack.sourceFingerprintsByPath?.[SAVE], saveFingerprint);
    assert.equal(reviewed.pack.sourceFingerprintsByPath?.[CANCEL], undefined);

    usePackaged({ common: { save: "Збережено", cancel: "Скасувати" } });
    const prepared = await applyAdminUpdateSelectedWebUiFromPackaged({
      actorUserId: "admin-1",
      locale: LOCALE,
      body: {
        expectedRevision: 2,
        updates: [{ path: SAVE, existingValue: translation, proposedValue: "Збережено" }],
      },
    });
    assert.equal(readWebUiStringLeaf(prepared.pack.messages, SAVE), "Збережено");
    assert.equal(readWebUiStringLeaf(prepared.pack.messages, CANCEL), "Скасувати");
    assert.equal(prepared.pack.sourceFingerprintsByPath?.[SAVE], saveFingerprint);
    assert.equal(prepared.pack.revision, 3);
  });
});
