/**
 * Language-neutral values equal canonical English.
 * Publication requires source review evidence. Selection alone does not.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import type { WebUiMessageTree } from "@hu/types";

import {
  assistantLocalizationKeysToTranslate,
  assistantLocalizationSourceFingerprint,
  classifyAssistantLocalizationLeaf,
  listApprovedAssistantLocalizationKeys,
} from "../../../src/modules/web-ui-message-packs/assistant-localization-scope.js";
import {
  LANGUAGE_NEUTRAL_REVIEW_REQUIRED,
  planSelectedPackagedWebUiUpdates,
} from "../../../src/modules/web-ui-message-packs/plan-selected-packaged-web-ui-updates.js";
import {
  collectStringPaths,
  loadBundledEnglishWebUiMessagePack,
  readWebUiStringLeaf,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.validate.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../../../");
const GEMINI = "assistantAdmin.codes.provider.gemini";
const SENTENCE = "auth.loginSubtitle";
const SAVE = "common.save";
const NOTE = "workspace.publishingPage.editor.helpers.editorialNotInserted";
const APPROVED_NOTE =
  "Ця примітка лишається поруч зі статтею. Застосувати й Замінити не вставляють її в текст.";

const english = loadBundledEnglishWebUiMessagePack();
const geminiEnglish = readWebUiStringLeaf(english, GEMINI)!;
const sentenceEnglish = readWebUiStringLeaf(english, SENTENCE)!;
const saveEnglish = readWebUiStringLeaf(english, SAVE)!;
const geminiFingerprint = assistantLocalizationSourceFingerprint(GEMINI, geminiEnglish);
const saveFingerprint = assistantLocalizationSourceFingerprint(SAVE, saveEnglish);

function errorsOf(
  pathKey: string,
  result: ReturnType<typeof planSelectedPackagedWebUiUpdates>,
): string[] {
  return result.entries.find((entry) => entry.path === pathKey)?.errors.slice() ?? [];
}

function deleteLeaf(tree: WebUiMessageTree, dotted: string): void {
  const parts = dotted.split(".");
  let cursor: WebUiMessageTree = tree;
  for (let index = 0; index < parts.length - 1; index += 1) {
    const next = cursor[parts[index] ?? ""];
    if (next == null || typeof next !== "object" || Array.isArray(next)) {
      return;
    }
    cursor = next;
  }
  delete cursor[parts[parts.length - 1] ?? ""];
}

describe("language-neutral publication", () => {
  it("accepts a verified missing language-neutral value and rejects an unreviewed English sentence", () => {
    const published = { common: { save: "Зберегти" } };
    const packaged = {
      common: { save: "Зберегти" },
      assistantAdmin: { codes: { provider: { gemini: geminiEnglish } } },
      auth: { loginSubtitle: sentenceEnglish },
    };
    const unreviewed = planSelectedPackagedWebUiUpdates({
      locale: "uk",
      paths: [GEMINI, SENTENCE],
      published,
      packaged,
      sourceFingerprintsByPath: {},
    });
    assert.match(errorsOf(GEMINI, unreviewed).join(" "), new RegExp(LANGUAGE_NEUTRAL_REVIEW_REQUIRED));
    assert.match(errorsOf(SENTENCE, unreviewed).join(" "), new RegExp(LANGUAGE_NEUTRAL_REVIEW_REQUIRED));
    assert.equal(unreviewed.messages, null);

    const mismatched = planSelectedPackagedWebUiUpdates({
      locale: "uk",
      paths: [GEMINI],
      published,
      packaged,
      sourceFingerprintsByPath: {},
      sourceReviews: [
        {
          locale: "uk",
          path: GEMINI,
          value: geminiEnglish,
          sourceFingerprint: "stale-fingerprint",
        },
      ],
    });
    assert.match(
      errorsOf(GEMINI, mismatched).join(" "),
      /Fingerprint review evidence does not match the current English source/,
    );
    assert.equal(mismatched.messages, null);

    const verified = planSelectedPackagedWebUiUpdates({
      locale: "uk",
      paths: [GEMINI],
      published,
      packaged,
      sourceFingerprintsByPath: {},
      sourceReviews: [
        {
          locale: "uk",
          path: GEMINI,
          value: geminiEnglish,
          sourceFingerprint: geminiFingerprint,
        },
      ],
    });
    assert.deepEqual(errorsOf(GEMINI, verified), []);
    assert.equal(readWebUiStringLeaf(verified.messages, GEMINI), geminiEnglish);
    assert.equal(readWebUiStringLeaf(verified.messages, SAVE), "Зберегти");
    assert.equal(
      verified.entries.find((entry) => entry.path === GEMINI)?.sourceFingerprint,
      geminiFingerprint,
    );
  });

  it("preserves a current language-neutral value and an unreviewed fingerprint gap", () => {
    const current = planSelectedPackagedWebUiUpdates({
      locale: "uk",
      paths: [GEMINI],
      published: { assistantAdmin: { codes: { provider: { gemini: geminiEnglish } } } },
      packaged: { assistantAdmin: { codes: { provider: { gemini: geminiEnglish } } } },
      sourceFingerprintsByPath: { [GEMINI]: geminiFingerprint },
      sourceReviews: [
        {
          locale: "uk",
          path: GEMINI,
          value: geminiEnglish,
          sourceFingerprint: geminiFingerprint,
        },
      ],
    });
    assert.deepEqual(errorsOf(GEMINI, current), ["Selected value is unchanged."]);
    assert.equal(current.messages, null);

    const gap = planSelectedPackagedWebUiUpdates({
      locale: "uk",
      paths: [SAVE],
      published: { common: { save: "Зберегти" } },
      packaged: { common: { save: "Зберегти" } },
      sourceFingerprintsByPath: {},
    });
    assert.notEqual("Зберегти", saveEnglish);
    assert.match(
      errorsOf(SAVE, gap).join(" "),
      /Fingerprint refresh requires review against the current English source/,
    );
    assert.equal(gap.messages, null);
    assert.equal(saveFingerprint.length, 64);
  });

  it("does not schedule a verified language-neutral value for translation", () => {
    const verified = classifyAssistantLocalizationLeaf({
      key: GEMINI,
      english: geminiEnglish,
      value: geminiEnglish,
      fingerprint: geminiFingerprint,
    });
    const unreviewedSentence = classifyAssistantLocalizationLeaf({
      key: SENTENCE,
      english: sentenceEnglish,
      value: sentenceEnglish,
      fingerprint: undefined,
    });
    assert.equal(verified, "existing_valid");
    assert.equal(unreviewedSentence, "english_source_copy");
    const scheduled = assistantLocalizationKeysToTranslate({
      keys: [GEMINI, SENTENCE],
      englishFlat: { [GEMINI]: geminiEnglish, [SENTENCE]: sentenceEnglish },
      existing: new Map([
        [GEMINI, geminiEnglish],
        [SENTENCE, sentenceEnglish],
      ]),
      fingerprints: { [GEMINI]: geminiFingerprint },
    });
    assert.deepEqual(scheduled.translate, [SENTENCE]);
    assert.equal(scheduled.counts.existing_valid, 1);
    assert.equal(scheduled.counts.english_source_copy, 1);
  });

  it("accepts all 944 Ukrainian keys and leaves unrelated published values unchanged", () => {
    const webText = readFileSync(
      path.join(repoRoot, "apps/web/src/features/i18n/messages/uk.json"),
      "utf8",
    );
    const apiText = readFileSync(
      path.join(repoRoot, "apps/api/assets/packaged-web-ui-catalogs/uk.json"),
      "utf8",
    );
    assert.equal(webText, apiText);
    const uk = JSON.parse(webText) as WebUiMessageTree;
    const supplemental = [
      "languageAdmin.downloadPublishedCatalog",
      "languageAdmin.publishedCatalogMissing",
      "languageAdmin.verifiedAgainstCurrentEnglishSource",
      "languageAdmin.languageNeutralReviewRequired",
    ];
    const keys = [
      ...listApprovedAssistantLocalizationKeys(collectStringPaths(english)),
      ...supplemental,
    ];
    assert.equal(keys.length, 944);
    assert.equal(readWebUiStringLeaf(uk, NOTE), APPROVED_NOTE);

    const published = structuredClone(uk);
    const reviews = [];
    for (const key of keys) {
      deleteLeaf(published, key);
      const value = readWebUiStringLeaf(uk, key);
      const source = readWebUiStringLeaf(english, key);
      assert.equal(typeof value, "string");
      assert.equal(typeof source, "string");
      if (value === source) {
        reviews.push({
          locale: "uk",
          path: key,
          value,
          sourceFingerprint: assistantLocalizationSourceFingerprint(key, source),
        });
      }
    }
    assert.equal(reviews.length, 8);
    const unrelated = readWebUiStringLeaf(published, SAVE);
    assert.equal(typeof unrelated, "string");
    assert.notEqual(unrelated, saveEnglish);

    const blocked = planSelectedPackagedWebUiUpdates({
      locale: "uk",
      paths: keys,
      published,
      packaged: uk,
      sourceFingerprintsByPath: {},
    });
    assert.equal(blocked.messages, null);
    const blockedKeys = blocked.entries
      .filter((entry) => entry.errors.length > 0)
      .map((entry) => entry.path)
      .sort();
    assert.deepEqual(
      blockedKeys,
      reviews.map((review) => review.path).sort(),
    );

    const accepted = planSelectedPackagedWebUiUpdates({
      locale: "uk",
      paths: keys,
      published,
      packaged: uk,
      sourceFingerprintsByPath: {},
      sourceReviews: reviews,
    });
    assert.deepEqual(accepted.validationErrors, []);
    assert.equal(
      accepted.entries.filter((entry) => entry.errors.length > 0).length,
      0,
    );
    assert.notEqual(accepted.messages, null);
    assert.equal(readWebUiStringLeaf(accepted.messages, SAVE), unrelated);
    assert.equal(readWebUiStringLeaf(accepted.messages, NOTE), APPROVED_NOTE);
    assert.equal(readWebUiStringLeaf(accepted.messages, GEMINI), geminiEnglish);
    for (const key of keys) {
      assert.equal(readWebUiStringLeaf(accepted.messages, key), readWebUiStringLeaf(uk, key));
    }
  });
});
