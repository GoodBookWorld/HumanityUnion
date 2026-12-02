/**
 * Public Collective Decision traceability uses version numbers.
 * Internal record ids stay on the projection and out of the sentence.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../..", "..");
const locales = ["en", "ar", "de", "es", "fr", "he", "ka", "pt", "uk", "zh-Hant"];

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
  leaves(
    JSON.parse(readFileSync(path.join(repoRoot, tree, `${locale}.json`), "utf8")),
    "",
    out,
  );
  return out;
}

const keys = {
  session: "initiativeExperience.author.collectiveDecision.public.traceabilityFromSession",
  petition: "initiativeExperience.author.collectiveDecision.public.traceabilityPetitionClause",
  revision: "initiativeExperience.author.collectiveDecision.public.traceabilityRevisionClause",
};

describe("Collective Decision public traceability", () => {
  it("does not interpolate internal ids and formats publication timestamps", () => {
    const source = readFileSync(
      path.join(here, "components/InitiativeCollectiveDecisionPublicResult.tsx"),
      "utf8",
    );
    assert.doesNotMatch(source, /sessionId:/);
    assert.doesNotMatch(source, /petitionId:/);
    assert.doesNotMatch(source, /revisionId:/);
    assert.match(source, /sessionVersion: projection\.traceability\.decisionSessionVersion/);
    assert.match(source, /petitionVersion: projection\.traceability\.petitionVersion/);
    assert.match(source, /revisionVersion: projection\.traceability\.revisionVersion/);
    assert.match(source, /participantSignatures/);
    assert.match(source, /formatLifecycleDateTime\(locale, projection\.closedAt\)/);
    assert.match(source, /formatLifecycleDateTime\(locale, projection\.closesAt\)/);
    assert.doesNotMatch(source, /stableJsonForDisplay/);
    assert.doesNotMatch(source, /projection\.outcomeSummary/);
    assert.doesNotMatch(source, /projection\.transparencyNote/);
  });

  it("keeps version references in all ten WEB and API catalogs", () => {
    for (const locale of locales) {
      const web = readCatalog("apps/web/src/features/i18n/messages", locale);
      const api = readCatalog("apps/api/assets/packaged-web-ui-catalogs", locale);
      assert.equal(web.size, 7001, locale);
      assert.equal(api.size, web.size, locale);
      for (const [key, value] of web) {
        assert.equal(api.get(key), value, `${locale} ${key}`);
      }
      const session = web.get(keys.session) ?? "";
      const petition = web.get(keys.petition) ?? "";
      const revision = web.get(keys.revision) ?? "";
      assert.match(session, /\{sessionVersion\}/);
      assert.match(petition, /\{petitionVersion\}/);
      assert.match(revision, /\{revisionVersion\}/);
      for (const value of [session, petition, revision]) {
        assert.doesNotMatch(value, /\{(sessionId|petitionId|revisionId)\}/);
      }
    }
  });
});
