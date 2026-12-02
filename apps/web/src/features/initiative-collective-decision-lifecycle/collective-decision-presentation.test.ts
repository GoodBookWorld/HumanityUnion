/**
 * Public Lifecycle headings, Collective Decision system sentences,
 * structured sections, and locale dates.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { CIVIC_TRANSLATION_FIELD_META } from "../language/civic-translation-field-meta";
import { formatLifecycleDateTime, formatOfficialResponseReceivedAt } from "../language/format-lifecycle-date-time";
import {
  OMIT_FROM_PUBLIC_TRANSLATED_FIELDS,
  PUBLIC_FIELD_LABEL_KEYS,
} from "../language/public-field-label-keys";
import {
  collectiveDecisionOutcomeMessageKey,
  collectiveDecisionOutcomeNeedsCounts,
  collectiveDecisionTransparencyMessageKey,
} from "./collective-decision-system-messages";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../..", "..");
const locales = ["en", "ar", "de", "es", "fr", "he", "ka", "pt", "uk", "zh-Hant"];
const rtl = ["ar", "he"];

function leaves(value: unknown, prefix: string, out: Map<string, string>): void {
  if (typeof value === "string") {
    out.set(prefix, value);
    return;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    leaves(child, prefix ? `${prefix}.${key}` : key, out);
  }
}

function readCatalog(tree: string, locale: string): Map<string, string> {
  const out = new Map<string, string>();
  leaves(JSON.parse(readFileSync(path.join(repoRoot, tree, `${locale}.json`), "utf8")), "", out);
  return out;
}

const outcomeCases = [
  ["cancelled", true, "author.collectiveDecision.public.outcomeCancelled"],
  ["unavailable", true, "author.collectiveDecision.public.outcomeUnavailable"],
  ["supported", true, "author.collectiveDecision.public.outcomeSupportedFinal"],
  ["supported", false, "author.collectiveDecision.public.outcomeSupportedCurrent"],
  ["not_supported", true, "author.collectiveDecision.public.outcomeNotSupportedFinal"],
  ["not_supported", false, "author.collectiveDecision.public.outcomeNotSupportedCurrent"],
  ["inconclusive", true, "author.collectiveDecision.public.outcomeInconclusiveFinal"],
  ["inconclusive", false, "author.collectiveDecision.public.outcomeInconclusiveCurrent"],
] as const;

describe("Lifecycle public presentation", () => {
  it("gives every rendered civic field a catalog heading", () => {
    for (const [kind, meta] of Object.entries(CIVIC_TRANSLATION_FIELD_META)) {
      if (kind === "civic_media") {
        assert.equal(PUBLIC_FIELD_LABEL_KEYS[kind], undefined);
        continue;
      }
      const labels = PUBLIC_FIELD_LABEL_KEYS[kind];
      const omitted = new Set(OMIT_FROM_PUBLIC_TRANSLATED_FIELDS[kind] ?? []);
      assert.ok(labels, kind);
      for (const field of meta.fieldOrder) {
        if (omitted.has(field) && field === "structuredContent") {
          assert.equal(labels?.[field], undefined, `${kind}.${field}`);
          continue;
        }
        assert.equal(typeof labels?.[field], "string", `${kind}.${field}`);
      }
    }
    assert.deepEqual(OMIT_FROM_PUBLIC_TRANSLATED_FIELDS.collective_decision, [
      "outcomeSummary",
      "transparencyNote",
      "structuredContent",
    ]);
  });

  it("covers every outcome variant and the transparency explanation", () => {
    for (const [code, isFinal, key] of outcomeCases) {
      assert.equal(collectiveDecisionOutcomeMessageKey(code, isFinal), key);
    }
    assert.equal(
      collectiveDecisionTransparencyMessageKey("inconclusive"),
      "author.collectiveDecision.public.transparencyExplanation",
    );
    assert.equal(
      collectiveDecisionTransparencyMessageKey("unavailable"),
      "author.collectiveDecision.public.transparencyRetentionEnded",
    );
    assert.equal(collectiveDecisionOutcomeNeedsCounts("supported"), true);
    assert.equal(collectiveDecisionOutcomeNeedsCounts("cancelled"), false);
    assert.equal(collectiveDecisionOutcomeNeedsCounts("unavailable"), false);
  });

  it("keeps structured sections and drops the raw JSON field", () => {
    const result = readFileSync(
      path.join(here, "components/InitiativeCollectiveDecisionPublicResult.tsx"),
      "utf8",
    );
    const route = readFileSync(
      path.join(repoRoot, "apps/web/src/app/collective-decisions/public/[decisionId]/page.tsx"),
      "utf8",
    );
    const messages = readFileSync(
      path.join(here, "components/CollectiveDecisionSystemMessages.tsx"),
      "utf8",
    );
    const sections = readFileSync(
      path.join(here, "components/CollectiveDecisionStructuredSections.tsx"),
      "utf8",
    );
    for (const source of [result, route]) {
      assert.doesNotMatch(source, /stableJsonForDisplay/);
      assert.match(source, /CollectiveDecisionStructuredSections/);
      assert.match(source, /CollectiveDecisionSystemMessages/);
      assert.match(source, /fieldOrder=\{\["question"\]\}/);
    }
    assert.match(result, /traceabilityFromSession/);
    assert.match(result, /sections\.supportingReferences/);
    assert.match(sections, /supportingReferences/);
    assert.match(sections, /approvedActions/);
    assert.match(sections, /decisionSummary/);
    assert.doesNotMatch(messages, /TranslatedContentView|enableOnDemandGenerate|originalContent/);
    assert.match(messages, /data-hu-system-message="collective-decision-outcome"/);
    assert.match(messages, /dir="auto"/);
  });

  it("formats Collective Decision and Official Response timestamps with the reading locale", () => {
    const iso = "2026-08-19T00:26:41.984Z";
    const uk = formatLifecycleDateTime("uk", iso);
    const ar = formatLifecycleDateTime("ar", iso);
    const en = formatLifecycleDateTime("en", iso);
    const ka = formatLifecycleDateTime("ka", iso);
    assert.ok(uk?.includes("00:26"));
    assert.match(uk ?? "", /серпня/);
    assert.match(ka ?? "", /აგვისტო/);
    assert.notEqual(ar, en);
    assert.equal(formatLifecycleDateTime("en", ""), null);
    assert.equal(formatLifecycleDateTime("en", "not-a-date"), null);
    assert.equal(formatOfficialResponseReceivedAt("uk", "2026-08-19"), formatLifecycleDateTime("uk", "2026-08-19", { includeTime: false }));
    assert.match(formatOfficialResponseReceivedAt("en", iso) ?? "", /00:26/);
    const official = readFileSync(
      path.join(
        repoRoot,
        "apps/web/src/features/initiative-official-response-lifecycle/components/InitiativeOfficialResponsePublicResult.tsx",
      ),
      "utf8",
    );
    assert.match(official, /formatOfficialResponseReceivedAt\(locale, response\.receivedAt\)/);
    assert.doesNotMatch(official, /date: response\.receivedAt/);
  });

  it("publishes the same new keys in every WEB and API catalog", () => {
    const english = readCatalog("apps/web/src/features/i18n/messages", "en");
    const required = [
      ...outcomeCases.map((item) => `initiativeExperience.${item[2]}`),
      "initiativeExperience.author.collectiveDecision.public.transparencyExplanation",
      "initiativeExperience.author.collectiveDecision.public.transparencyRetentionEnded",
      "initiativeExperience.author.collectiveDecision.public.outcomeSummaryLabel",
      "initiativeExperience.author.collectiveDecision.public.transparencyNoteLabel",
      "initiativeExperience.publicCivicFields.civic_archive.timeline",
      "initiativeExperience.publicCivicFields.decision_session.purpose",
    ];
    for (const locale of locales) {
      const web = readCatalog("apps/web/src/features/i18n/messages", locale);
      const api = readCatalog("apps/api/assets/packaged-web-ui-catalogs", locale);
      assert.equal(web.size, 6909, locale);
      assert.equal(api.size, web.size, locale);
      for (const [key, value] of web) {
        assert.equal(api.get(key), value, `${locale} ${key}`);
      }
      for (const key of required) {
        const value = web.get(key) ?? "";
        assert.ok(value.length > 0, `${locale} ${key}`);
        if (locale !== "en" && rtl.concat(["uk", "de"]).includes(locale)) {
          assert.notEqual(value, english.get(key), `${locale} ${key}`);
        }
      }
      for (const key of [
        "initiativeExperience.author.collectiveDecision.public.outcomeSupportedFinal",
        "initiativeExperience.author.collectiveDecision.public.outcomeInconclusiveCurrent",
      ]) {
        assert.match(web.get(key) ?? "", /\{support\}/);
        assert.match(web.get(key) ?? "", /\{doNotSupport\}/);
        assert.match(web.get(key) ?? "", /\{abstain\}/);
      }
    }
    for (const labels of Object.values(PUBLIC_FIELD_LABEL_KEYS)) {
      for (const key of Object.values(labels ?? {})) {
        assert.equal(typeof english.get(`initiativeExperience.${key}`), "string", key);
      }
    }
  });
});
