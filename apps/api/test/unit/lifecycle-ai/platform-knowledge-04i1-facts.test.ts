import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import {
  EXTERNAL_ASSISTANCE_RESPONSE_SCHEMA_VERSION,
  RUNTIME_EXTERNAL_ASSISTANCE_RESPONSE_SCHEMA_VERSION,
} from "../../../src/modules/lifecycle-ai/external-assistance-response-contract.js";
import {
  assertFactRelationships,
  resolveFactAuthorization,
} from "../../../src/modules/lifecycle-ai/platform-knowledge/bind-module.js";
import { PLATFORM_KNOWLEDGE_MODULES } from "../../../src/modules/lifecycle-ai/platform-knowledge/catalog.js";
import { PLATFORM_KNOWLEDGE_ANSWER_KEY_MANIFEST } from "../../../src/modules/lifecycle-ai/platform-knowledge/localization-answer-key-manifest.js";
import {
  PLATFORM_KNOWLEDGE_FACT_KINDS,
  PLATFORM_KNOWLEDGE_INTENT_IDS,
  type PlatformKnowledgeFact,
  type PlatformKnowledgeModule,
} from "../../../src/modules/lifecycle-ai/platform-knowledge/types.js";
import { PLATFORM_KNOWLEDGE_VERSION } from "../../../src/modules/lifecycle-ai/platform-knowledge/version.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../../..");
const AUTHORITATIVE = [
  "participant_member",
  "membership",
  "blog_publishing",
  "blog_author_access",
  "initiatives",
  "lifecycle_petition",
  "public_choice",
  "participation_representative",
  "regional_program",
  "volunteer",
] as const;

const KIND_COUNTS = {
  definition: 36,
  permission: 11,
  restriction: 54,
  procedure: 35,
  route: 10,
} as const;

function moduleById(moduleId: string): PlatformKnowledgeModule {
  const found = PLATFORM_KNOWLEDGE_MODULES.find((module) => module.moduleId === moduleId);
  assert.ok(found, moduleId);
  return found;
}

function englishAt(key: string): string | null {
  const catalog = JSON.parse(readFileSync(path.join(REPO_ROOT, "apps/web/src/features/i18n/messages/en.json"), "utf8")) as Record<string, unknown>;
  let current: unknown = catalog;
  for (const part of key.split(".")) {
    if (!current || typeof current !== "object" || !(part in current)) return null;
    current = (current as Record<string, unknown>)[part];
  }
  return typeof current === "string" ? current : null;
}

function fact(input: Partial<PlatformKnowledgeFact> & Pick<PlatformKnowledgeFact, "factId" | "requiresFactIds">): PlatformKnowledgeFact {
  return {
    kind: "restriction",
    statement: input.factId,
    moduleId: "membership",
    labelKey: `platformKnowledge.fact.${input.factId}`,
    source: "module_statement",
    statementDigest: "digest",
    workflowId: input.workflowId,
    ...input,
  };
}

describe("HU-AI-03C.4I.1 authoritative facts", () => {
  it("keeps the catalog counts and separates historical contract 1.0.0 from runtime 1.1.0", () => {
    assert.equal(PLATFORM_KNOWLEDGE_VERSION, "hu-platform-knowledge-1.3.1");
    assert.equal(EXTERNAL_ASSISTANCE_RESPONSE_SCHEMA_VERSION, "1.0.0");
    assert.equal(RUNTIME_EXTERNAL_ASSISTANCE_RESPONSE_SCHEMA_VERSION, "1.1.0");
    assert.equal(PLATFORM_KNOWLEDGE_MODULES.length, 46);
    assert.equal(PLATFORM_KNOWLEDGE_INTENT_IDS.length, 48);
    const workflows = PLATFORM_KNOWLEDGE_MODULES.reduce((sum, module) => sum + (module.workflows?.length ?? 0), 0);
    assert.equal(workflows, 26);
    const authoritative = PLATFORM_KNOWLEDGE_MODULES.filter((module) => module.factCoverage === "authoritative");
    assert.deepEqual(authoritative.map((module) => module.moduleId).sort(), [...AUTHORITATIVE].sort());
    assert.equal(PLATFORM_KNOWLEDGE_MODULES.filter((module) => module.factCoverage === "legacy").length, 36);
  });

  it("validates fact identity, inheritance, localization, and routes", () => {
    const ids = new Set<string>();
    const kinds = { definition: 0, permission: 0, restriction: 0, procedure: 0, route: 0 };
    const manifest = new Set(PLATFORM_KNOWLEDGE_ANSWER_KEY_MANIFEST.map((entry) => entry.key));
    for (const module of PLATFORM_KNOWLEDGE_MODULES) {
      if (module.factCoverage === "legacy") {
        assert.equal(module.facts.length, 0, module.moduleId);
        assert.ok(module.content.trim().length > 0, module.moduleId);
        continue;
      }
      const narrative = module.facts
        .filter((entry) => entry.source === "module_statement")
        .map((entry) => entry.statement)
        .join("\n");
      assert.equal(module.content, narrative, module.moduleId);
      const clauseText = new Set(
        (module.workflows ?? []).flatMap((workflow) => [workflow.result, ...workflow.steps, ...workflow.restrictions]),
      );
      for (const entry of module.facts) {
        assert.equal(ids.has(entry.factId), false, entry.factId);
        ids.add(entry.factId);
        assert.equal(entry.factId.startsWith(`${module.moduleId}.`), true, entry.factId);
        assert.equal(PLATFORM_KNOWLEDGE_FACT_KINDS.includes(entry.kind), true);
        assert.ok(entry.statement.trim());
        assert.equal(entry.moduleId, module.moduleId);
        kinds[entry.kind] += 1;
        const auth = resolveFactAuthorization(module, entry);
        assert.ok(auth.audiences.length > 0, entry.factId);
        assert.ok(auth.audiences.every((audience) => module.audiences.includes(audience)), entry.factId);
        if (entry.workflowId) {
          const workflow = module.workflows?.find((item) => item.workflowId === entry.workflowId);
          assert.ok(workflow, entry.factId);
          assert.equal(auth.authentication, workflow.authentication);
        }
        if (entry.source === "workflow_clause") {
          assert.equal(clauseText.has(entry.statement), true, entry.factId);
        }
        if (entry.route && !entry.route.includes("{")) {
          const page = path.join(REPO_ROOT, "apps/web/src/app", entry.route.replace(/^\//, ""), "page.tsx");
          assert.equal(existsSync(page), true, entry.route);
        }
        if (entry.labelKey.startsWith("platformKnowledge.fact.")) {
          assert.equal(manifest.has(entry.labelKey), true, entry.labelKey);
        }
        assert.equal(englishAt(entry.labelKey), entry.statement, entry.labelKey);
        assert.equal(entry.statementDigest, createHash("sha256").update(entry.statement).digest("hex"));
      }
    }
    assert.equal(ids.size, 146);
    assert.deepEqual(kinds, KIND_COUNTS);
    const membership = moduleById("membership");
    const reversed = [...membership.facts].reverse().map((entry) => entry.factId);
    assert.deepEqual(new Set(reversed), new Set(membership.facts.map((entry) => entry.factId)));
    assert.equal(reversed.some((id) => /\.\d+$/.test(id)), false);
  });

  it("rejects circular, unknown, and privilege-expanding fact relationships", () => {
    const shared = {
      visibility: "public" as const,
      audiences: ["anonymous", "participant"] as const,
      workflows: [{
        workflowId: "w",
        intentId: "explain_platform" as const,
        authentication: "authenticated" as const,
        audiences: ["participant"] as const,
        startRoute: "/initiatives",
        labelKeys: [],
        steps: [],
        result: "",
        restrictions: [],
      }],
    };
    assert.throws(
      () => assertFactRelationships("membership", [
        fact({ factId: "membership.a", requiresFactIds: ["membership.b"] }),
        fact({ factId: "membership.b", requiresFactIds: ["membership.a"] }),
      ], { ...shared, visibility: "participant", audiences: ["participant"] }),
      /Circular fact dependency/,
    );
    assert.throws(
      () => assertFactRelationships("membership", [
        fact({ factId: "membership.a", requiresFactIds: ["membership.missing"] }),
      ], { ...shared, visibility: "participant", audiences: ["participant"] }),
      /outside membership/,
    );
    assert.throws(
      () => assertFactRelationships("public_choice", [
        fact({ factId: "public_choice.broad", moduleId: "public_choice", requiresFactIds: ["public_choice.narrow"] }),
        fact({
          factId: "public_choice.narrow",
          moduleId: "public_choice",
          workflowId: "w",
          requiresFactIds: [],
        }),
      ], shared),
      /widen access/,
    );
  });

  it("preserves the verified claims from the ten migrated modules", () => {
    const textOf = (moduleId: string) => {
      const module = moduleById(moduleId);
      return [module.content, ...(module.workflows ?? []).flatMap((workflow) => [workflow.result, ...workflow.steps, ...workflow.restrictions])].join("\n");
    };
    assert.match(textOf("participant_member"), /foundational actor identity/);
    assert.match(textOf("participant_member"), /not a prerequisite for ordinary participation/);
    assert.match(textOf("membership"), /Membership Contribution/);
    assert.match(textOf("membership"), /does not change voting power/);
    assert.match(textOf("membership"), /\/workspace\/authoring/);
    assert.doesNotMatch(textOf("membership"), /financial|paid fee|ceremonial/i);
    assert.match(textOf("blog_author_access"), /submit for review|Submit application/i);
    assert.match(textOf("blog_publishing"), /unless Safety requires review/);
    assert.match(textOf("blog_publishing"), /not the Knowledge Center/);
    assert.match(textOf("blog_author_access"), /never approve an application/);
    assert.match(textOf("initiatives"), /saved draft stays with the steward/);
    assert.match(textOf("initiatives"), /\/initiatives\/create/);
    assert.match(textOf("initiatives"), /Public\/private presentation boundaries/);
    assert.equal(moduleById("initiatives").facts.some((entry) => entry.route === "/private"), false);
    assert.match(textOf("lifecycle_petition"), /at most 3 Petition slots/);
    assert.match(textOf("lifecycle_petition"), /Withdraw Signature/);
    assert.match(textOf("lifecycle_petition"), /not an official governmental or legally binding vote/);
    assert.match(textOf("public_choice"), /72 hours/);
    assert.match(textOf("public_choice"), /not automatically merged/);
    assert.match(textOf("public_choice"), /not official election results/);
    assert.match(textOf("public_choice"), /Membership does not change voting power/);
    assert.match(textOf("participation_representative"), /Support \/ Do Not Support signals/);
    assert.match(textOf("participation_representative"), /distinct Lifecycle action/);
    assert.match(textOf("regional_program"), /not a Representative appointment/);
    assert.match(textOf("regional_program"), /not an approved commitment/);
    assert.match(textOf("regional_program"), /One active application/);
    assert.match(textOf("volunteer"), /\/volunteer/);
    assert.match(textOf("volunteer"), /not a Representative appointment/);
    assert.match(textOf("volunteer"), /does not grant legal authority/);
    const regional = moduleById("regional_program");
    const application = regional.facts.find((entry) => entry.factId === "regional_program.submit_application");
    assert.ok(application?.requiresFactIds.includes("regional_program.not_appointment"));
    const trusted = moduleById("blog_publishing").facts.find((entry) => entry.factId === "blog_publishing.trusted_author_publish");
    assert.ok(trusted?.requiresFactIds.includes("blog_publishing.safety_not_bypassed"));
  });

  it("leaves the saved evaluation evidence unchanged", () => {
    const hashes = {
      "apps/api/.runtime/hu-ai-03c4b-live-evaluation-report.json":
        "e5c7829040ccb676cc12b01bdcaafde799f9ff1b5750f53d1f4102a9dc8ab130",
      "apps/api/.runtime/hu-ai-03c4e-targeted-live-evaluation-report.json":
        "80177a67ae93e8261a9097fe0bb489cfd28027a66ec15fbd15882d32a4f9f3fc",
      "apps/api/.runtime/hu-ai-03c4c-evaluation-review.md":
        "b37237388f0614e7944372250640ff2a5c87779f85e745f28decd6ee8057587f",
      "apps/api/.runtime/hu-ai-03c4f-targeted-evaluation-review.md":
        "be5d3333d33e141f1cb19e15b3e499a97041780b5ebf58acbf51dd7da93bd2ef",
    };
    for (const [file, expected] of Object.entries(hashes)) {
      const digest = createHash("sha256").update(readFileSync(path.join(REPO_ROOT, file))).digest("hex");
      assert.equal(digest, expected, file);
    }
  });
});
