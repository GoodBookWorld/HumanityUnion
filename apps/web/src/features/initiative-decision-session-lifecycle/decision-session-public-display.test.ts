/**
 * Public Decision Session traceability and publication date.
 * Version references stay in the catalog sentence. Internal record ids do not.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { formatDecisionSessionPublishedDate } from "./format-decision-session-published-date.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, "../../..");
const repoRoot = path.resolve(webRoot, "../..");
const locales = ["en", "ar", "de", "es", "fr", "he", "ka", "pt", "uk", "zh-Hant"];
const publishedAt = "2026-08-19T00:26:41.984Z";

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
  const file = path.join(repoRoot, tree, `${locale}.json`);
  const out = new Map<string, string>();
  leaves(JSON.parse(readFileSync(file, "utf8")), "", out);
  return out;
}

const petitionKey =
  "initiativeExperience.author.decisionSession.public.traceabilityFromPetition";
const revisionKey = "initiativeExperience.author.decisionSession.public.revisionClause";

describe("Decision Session public traceability and publication date", () => {
  it("formats a publication timestamp in the reading locale and rejects invalid values", () => {
    for (const locale of ["en-US", "uk", "ar", "he", "de"]) {
      const formatted = formatDecisionSessionPublishedDate(publishedAt, locale);
      assert.equal(typeof formatted, "string");
      assert.doesNotMatch(formatted ?? "", /T00:26:41\.984Z/);
      assert.match(formatted ?? "", /2026/);
    }
    const georgian = formatDecisionSessionPublishedDate(publishedAt, "ka");
    assert.equal(georgian, "19 აგვისტო, 2026");
    assert.equal(formatDecisionSessionPublishedDate("", "en"), null);
    assert.equal(formatDecisionSessionPublishedDate("   ", "en"), null);
    assert.equal(formatDecisionSessionPublishedDate("not-a-date", "en"), null);
    assert.equal(formatDecisionSessionPublishedDate(undefined, "en"), null);
  });

  it("does not pass internal ids or the raw timestamp into public prose", () => {
    const source = readFileSync(
      path.join(here, "components/InitiativeDecisionSessionPublicResult.tsx"),
      "utf8",
    );
    assert.match(source, /useControlledLifecyclePreferredTermsLocale/);
    assert.match(source, /formatDecisionSessionPublishedDate\(projection\.publishedAt, locale\)/);
    assert.doesNotMatch(source, /date:\s*projection\.publishedAt/);
    assert.doesNotMatch(source, /petitionId:/);
    assert.doesNotMatch(source, /revisionId:/);
    assert.match(source, /petitionVersion: projection\.traceability\.petitionVersion/);
    assert.match(source, /revisionVersion: projection\.traceability\.revisionVersion/);
    assert.match(source, /participantSignatures/);
    assert.match(source, /memberSignatures/);
    assert.match(source, /visitorSignals/);
  });

  it("keeps human-readable version references in all ten WEB and API catalogs", () => {
    for (const locale of locales) {
      const web = readCatalog("apps/web/src/features/i18n/messages", locale);
      const api = readCatalog("apps/api/assets/packaged-web-ui-catalogs", locale);
      assert.equal(web.size, 7001, locale);
      assert.equal(api.size, web.size, locale);
      for (const [key, value] of web) {
        assert.equal(api.get(key), value, `${locale} ${key}`);
      }
      const petition = web.get(petitionKey);
      const revision = web.get(revisionKey);
      assert.equal(typeof petition, "string");
      assert.equal(typeof revision, "string");
      assert.match(petition ?? "", /\{petitionVersion\}/);
      assert.match(petition ?? "", /\{revisionClause\}/);
      assert.match(petition ?? "", /\{participants\}/);
      assert.match(petition ?? "", /\{members\}/);
      assert.match(petition ?? "", /\{visitors\}/);
      assert.match(revision ?? "", /\{revisionVersion\}/);
      assert.doesNotMatch(petition ?? "", /\{petitionId\}/);
      assert.doesNotMatch(petition ?? "", /\{revisionId\}/);
      assert.doesNotMatch(revision ?? "", /\{revisionId\}/);
      assert.doesNotMatch(revision ?? "", /\{petitionId\}/);
    }
  });
});
