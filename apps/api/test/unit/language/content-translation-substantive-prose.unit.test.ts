/**
 * HU-LOC-INT-07G.2 — substantive prose must not hide behind a translated title.
 * Deterministic. No provider calls.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import type { TranslatedContentRecord } from "@hu/types";
import { findSubstantiveUntranslatedProse, isLanguageIndependentSourceValue } from "@hu/types";

import { assertSubstantiveProseTranslated } from "../../../src/modules/language/content-translation-output-validation.js";
import { buildContentTranslationSourceVersion } from "../../../src/modules/language/content-translation-version.js";
import { ContentTranslationValidationError } from "../../../src/modules/language/content-translation-failure-metadata.js";
import { classifyContentTranslationValidity } from "../../../src/modules/language/content-translation-validity.js";
import {
  planPresentationLocaleCoverage,
  uniquePresentationsRequiringWork,
} from "../../../src/modules/language/public-localization-corpus.js";
import { resolveStructuredTranslatedDisplay } from "../../../src/modules/language/resolve-translated-display.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");

const DESCRIPTION =
  "The neighborhood needs a safe crossing at the school so children can walk there.";

function row(input: {
  readonly sourceKind: TranslatedContentRecord["sourceKind"];
  readonly fields: Record<string, string>;
  readonly translationKind?: TranslatedContentRecord["translationKind"];
  readonly sourceLanguage?: TranslatedContentRecord["sourceLanguage"];
  readonly targetLanguage?: TranslatedContentRecord["targetLanguage"];
}): TranslatedContentRecord {
  return {
    translationId: "t-uk",
    sourceKind: input.sourceKind,
    sourceRecordId: "record-1",
    sourceVersion: "v1",
    sourceLanguage: input.sourceLanguage ?? "en",
    targetLanguage: input.targetLanguage ?? "uk",
    translatedContent: input.fields,
    translationProvider: "gemini",
    translationKind: input.translationKind ?? "machine",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    stale: false,
    freshness: "current",
  };
}

describe("substantive prose validity", () => {
  it("keeps short tokens, names, and identifiers unchanged", () => {
    for (const value of ["UNESCO", "New York", "in_progress", "high", "https://hu.example", "42%"]) {
      assert.equal(isLanguageIndependentSourceValue(value), true, value);
    }
    assert.equal(
      isLanguageIndependentSourceValue(DESCRIPTION),
      false,
    );
  });

  it("keeps a non-English initiative current when the loader language is not evidence", () => {
    const original = {
      title: "Шкільний перехід",
      description: "Району потрібен безпечний перехід біля школи, щоб діти могли туди дійти.",
    };
    const translated = {
      title: "School crossing",
      description: original.description,
    };
    const classification = classifyContentTranslationValidity({
      translation: row({ sourceKind: "initiative", fields: translated }),
      liveSourceVersion: "v1",
      originalFields: original,
    });
    assert.equal(classification.reconciliationState, "READY");
    assert.equal(classification.workRemaining, false);

    const planned = planPresentationLocaleCoverage({
      sourceKind: "initiative",
      sourceRecordId: "record-1",
      sourceLanguage: "en",
      sourceVersion: "v1",
      presentation: original,
      targetLanguage: "uk",
      originalFields: original,
      translationRows: [row({ sourceKind: "initiative", fields: translated })],
    });
    assert.equal(planned.state, "CURRENT");
    assert.equal(planned.workItem, null);
    assert.doesNotThrow(() =>
      assertSubstantiveProseTranslated({
        sourceKind: "initiative",
        sourceLanguage: "en",
        targetLanguage: "uk",
        sourceFields: original,
        translatedFields: translated,
      }),
    );

    const resolved = resolveStructuredTranslatedDisplay({
      originalFields: original,
      originalLanguage: "en",
      preferredReadingLanguage: "uk",
      translations: [row({ sourceKind: "initiative", fields: translated })],
    });
    assert.equal(resolved.presentationMode, "preferred_translation");
    assert.equal(resolved.content.title, "School crossing");
    assert.equal(resolved.content.description, original.description);
  });

  it("still rejects unchanged substantive prose when the source language is reliable", () => {
    const original = { title: "School crossing", description: DESCRIPTION };
    const translated = { title: "Шкільний перехід", description: DESCRIPTION };
    const classification = classifyContentTranslationValidity({
      translation: row({ sourceKind: "blog_post", fields: translated }),
      liveSourceVersion: "v1",
      originalFields: original,
    });
    assert.equal(classification.reconciliationState, "INVALID");
    assert.equal(classification.workRemaining, true);
    assert.deepEqual(classification.reasons, ["substantive_prose_untranslated"]);
    assert.throws(
      () =>
        assertSubstantiveProseTranslated({
          sourceKind: "blog_post",
          sourceLanguage: "en",
          targetLanguage: "uk",
          sourceFields: original,
          translatedFields: translated,
        }),
      (error: unknown) =>
        error instanceof ContentTranslationValidationError &&
        error.reasonCode === "SUBSTANTIVE_PROSE_UNTRANSLATED",
    );
  });

  it("accepts a translated description with an unchanged proper-name title", () => {
    const original = { title: "UNESCO", description: DESCRIPTION };
    const translated = { title: "UNESCO", description: "Району потрібен безпечний перехід біля школи." };
    const classification = classifyContentTranslationValidity({
      translation: row({ sourceKind: "initiative", fields: translated }),
      liveSourceVersion: "v1",
      originalFields: original,
    });
    assert.equal(classification.reconciliationState, "READY");
    assert.equal(classification.workRemaining, false);
  });

  it("accepts identical prose when the record language is the target locale", () => {
    const original = {
      title: "Шкільний перехід",
      description: "Району потрібен безпечний перехід біля школи, щоб діти могли туди дійти.",
      structuredContent: JSON.stringify({
        decisionContext: "Родини просили безпечніший шлях до школи.",
        objectives: ["Залишити наявний перехід відкритим"],
      }),
    };
    const classification = classifyContentTranslationValidity({
      translation: row({
        sourceKind: "decision_session",
        sourceLanguage: "uk",
        targetLanguage: "uk",
        fields: original,
      }),
      liveSourceVersion: "v1",
      originalFields: original,
    });
    assert.equal(classification.reconciliationState, "NOT_APPLICABLE");
    assert.equal(classification.workRemaining, false);

    const planned = planPresentationLocaleCoverage({
      sourceKind: "decision_session",
      sourceRecordId: "record-1",
      sourceLanguage: "uk",
      sourceVersion: "v1",
      presentation: original,
      targetLanguage: "uk",
      originalFields: original,
      translationRows: [],
    });
    assert.equal(planned.state, "CURRENT");
    assert.equal(planned.workItem, null);

    assert.doesNotThrow(() =>
      assertSubstantiveProseTranslated({
        sourceKind: "decision_session",
        sourceLanguage: "uk",
        targetLanguage: "uk",
        sourceFields: original,
        translatedFields: original,
      }),
    );

    const version = buildContentTranslationSourceVersion({
      fields: { title: original.title, description: original.description },
      versionStamp: "stamp",
    });
    assert.equal(
      version,
      buildContentTranslationSourceVersion({
        fields: { title: original.title, description: original.description },
        versionStamp: "stamp",
      }),
    );
  });

  it("preserves an author-approved row whose description matches the source", () => {
    const classification = classifyContentTranslationValidity({
      translation: row({
        sourceKind: "initiative",
        translationKind: "author-approved",
        fields: { title: "School crossing", description: DESCRIPTION },
      }),
      liveSourceVersion: "v1",
      originalFields: { title: "School crossing", description: DESCRIPTION },
    });
    assert.equal(classification.reconciliationState, "READY");
    assert.equal(classification.presentationEligible, true);
  });

  it("rejects partially untranslated and malformed decision-session structured content", () => {
    const structured = JSON.stringify({
      decisionContext: "Families asked for a safer walk to school.",
      objectives: ["Keep the existing crossing open"],
      options: ["A"],
    });
    const partial = JSON.stringify({
      decisionContext: "Родини просили безпечніший шлях до школи.",
      objectives: ["Keep the existing crossing open"],
      options: ["A"],
    });
    const gaps = findSubstantiveUntranslatedProse({
      originalFields: {
        title: "Session",
        purpose: "Families asked for a safer walk to school.",
        decisionQuestion: "Which crossing should the city build?",
        structuredContent: structured,
      },
      localizedFields: {
        title: "Сесія",
        purpose: "Родини просили безпечніший шлях до школи.",
        decisionQuestion: "Який перехід має побудувати місто?",
        structuredContent: partial,
      },
      exemptKeys: ["title"],
    });
    assert.ok(gaps.some((gap) => gap.path.includes("objectives") && gap.reason === "untranslated"));

    const partialRow = classifyContentTranslationValidity({
      translation: row({
        sourceKind: "decision_session",
        fields: {
          title: "Сесія",
          purpose: "Родини просили безпечніший шлях до школи.",
          decisionQuestion: "Який перехід має побудувати місто?",
          structuredContent: partial,
        },
      }),
      liveSourceVersion: "v1",
      originalFields: {
        title: "Session",
        purpose: "Families asked for a safer walk to school.",
        decisionQuestion: "Which crossing should the city build?",
        structuredContent: structured,
      },
    });
    assert.equal(partialRow.reconciliationState, "READY");
    assert.equal(partialRow.workRemaining, false);

    const malformed = classifyContentTranslationValidity({
      translation: row({
        sourceKind: "decision_session",
        fields: {
          title: "Сесія",
          purpose: "Родини просили безпечніший шлях до школи.",
          decisionQuestion: "Який перехід має побудувати місто?",
          structuredContent: "not json",
        },
      }),
      liveSourceVersion: "v1",
      originalFields: {
        title: "Session",
        purpose: "Families asked for a safer walk to school.",
        decisionQuestion: "Which crossing should the city build?",
        structuredContent: structured,
      },
    });
    assert.equal(malformed.reasons[0], "structured_content_malformed");
    assert.equal(malformed.workRemaining, true);

    const resolved = resolveStructuredTranslatedDisplay({
      originalFields: {
        title: "Session",
        purpose: "Families asked for a safer walk to school.",
        decisionQuestion: "Which crossing should the city build?",
        structuredContent: structured,
      },
      originalLanguage: "en",
      preferredReadingLanguage: "uk",
      translations: [
        row({
          sourceKind: "decision_session",
          fields: {
            title: "Сесія",
            purpose: "Родини просили безпечніший шлях до школи.",
            decisionQuestion: "Який перехід має побудувати місто?",
            structuredContent: partial,
          },
        }),
      ],
    });
    assert.equal(resolved.presentationMode, "preferred_translation");
    assert.equal(resolved.content.title, "Сесія");
    assert.equal(resolved.content.purpose, "Родини просили безпечніший шлях до школи.");
    assert.equal(resolved.content.decisionQuestion, "Який перехід має побудувати місто?");
    assert.equal(resolved.content.structuredContent, "");
  });

  it("schedules a reliable incomplete row once, and does not schedule equality alone", () => {
    const original = { title: "School crossing", description: DESCRIPTION };
    const incomplete = planPresentationLocaleCoverage({
      sourceKind: "blog_post",
      sourceRecordId: "record-1",
      sourceLanguage: "en",
      sourceVersion: "v1",
      presentation: original,
      targetLanguage: "uk",
      originalFields: original,
      translationRows: [
        row({
          sourceKind: "blog_post",
          fields: { title: "Шкільний перехід", description: DESCRIPTION },
        }),
      ],
    });
    assert.equal(incomplete.state, "INVALID");
    assert.equal(incomplete.workItem?.sourceVersion, "v1");
    assert.equal(
      uniquePresentationsRequiringWork(incomplete.workItem ? [incomplete.workItem] : []).length,
      1,
    );

    const repaired = planPresentationLocaleCoverage({
      sourceKind: "blog_post",
      sourceRecordId: "record-1",
      sourceLanguage: "en",
      sourceVersion: "v1",
      presentation: original,
      targetLanguage: "uk",
      originalFields: original,
      translationRows: [
        row({
          sourceKind: "blog_post",
          fields: {
            title: "Шкільний перехід",
            description: "Району потрібен безпечний перехід біля школи, щоб діти могли туди дійти.",
          },
        }),
      ],
    });
    assert.equal(repaired.state, "CURRENT");
    assert.equal(repaired.workItem, null);
  });

  it("uses catalog headings for commitment and tracking in every supported catalog", () => {
    const locales = ["en", "ar", "de", "es", "fr", "he", "ka", "pt", "uk", "zh-Hant"];
    const section = readFileSync(
      path.join(root, "apps/web/src/features/language/components/CivicPublicTranslatedSection.tsx"),
      "utf8",
    );
    assert.match(section, /author\.commitment\.fields\.title/);
    assert.match(section, /author\.commitment\.public\.approvedAction/);
    assert.match(section, /author\.tracking\.public\.currentStage/);
    assert.match(section, /author\.tracking\.fields\.summary/);

    const hook = readFileSync(
      path.join(root, "apps/web/src/features/language/use-hu-persisted-ordinary-fields.ts"),
      "utf8",
    );
    assert.match(hook, /decision_session/);
    assert.match(hook, /structuredContent/);

    for (const locale of locales) {
      const web = JSON.parse(
        readFileSync(path.join(root, "apps/web/src/features/i18n/messages", `${locale}.json`), "utf8"),
      ) as {
        initiativeExperience: {
          author: {
            commitment: { public: { approvedAction: string } };
            tracking: { public: { approvedAction: string; currentStage: string } };
          };
        };
      };
      const api = JSON.parse(
        readFileSync(
          path.join(root, "apps/api/assets/packaged-web-ui-catalogs", `${locale}.json`),
          "utf8",
        ),
      ) as typeof web;
      const webCommitment = web.initiativeExperience.author.commitment.public.approvedAction;
      const webTracking = web.initiativeExperience.author.tracking.public;
      assert.ok(webCommitment.trim().length > 0, locale);
      assert.ok(webTracking.currentStage.trim().length > 0, locale);
      assert.equal(api.initiativeExperience.author.commitment.public.approvedAction, webCommitment);
      assert.equal(api.initiativeExperience.author.tracking.public.approvedAction, webTracking.approvedAction);
      assert.equal(api.initiativeExperience.author.tracking.public.currentStage, webTracking.currentStage);
    }
  });
});
