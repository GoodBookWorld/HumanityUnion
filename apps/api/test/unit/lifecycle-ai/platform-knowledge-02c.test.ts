import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import {
  getInitiativeLifecycleStageDefinition,
  getLifecycleStageRouteForProfile,
  INITIATIVE_LIFECYCLE_STAGE_REGISTRY,
} from "@hu/types";

import { resolveLocalizedKnowledgeText } from "../../../src/modules/lifecycle-ai/knowledge-statement-localization.js";
import { PLATFORM_KNOWLEDGE_ANSWER_KEY_MANIFEST } from "../../../src/modules/lifecycle-ai/platform-knowledge/localization-answer-key-manifest.js";
import { PLATFORM_KNOWLEDGE_MODULES } from "../../../src/modules/lifecycle-ai/platform-knowledge/catalog.js";
import { retrievePlatformKnowledge } from "../../../src/modules/lifecycle-ai/platform-knowledge/retrieve-platform-knowledge.js";
import {
  PLATFORM_KNOWLEDGE_INTENT_IDS,
  type PlatformKnowledgeIntentId,
} from "../../../src/modules/lifecycle-ai/platform-knowledge/types.js";
import { PLATFORM_KNOWLEDGE_VERSION } from "../../../src/modules/lifecycle-ai/platform-knowledge/version.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../../..");
const ENGLISH_CATALOG = path.join(REPO_ROOT, "apps/web/src/features/i18n/messages/en.json");

const STAGE_IDS = new Set<string>([
  ...INITIATIVE_LIFECYCLE_STAGE_REGISTRY.map((stage) => stage.stageId),
  "revision",
]);

function readEnglishCatalog(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(ENGLISH_CATALOG, "utf8")) as Record<string, unknown>;
}

function catalogLeaf(catalog: Record<string, unknown>, key: string): string | null {
  let current: unknown = catalog;
  for (const part of key.split(".")) {
    if (!current || typeof current !== "object" || !(part in current)) {
      return null;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return typeof current === "string" ? current : null;
}

function routePage(route: string): string {
  return path.join(REPO_ROOT, "apps/web/src/app", route.replace(/^\//, ""), "page.tsx");
}

function routeSentence(profile: "STANDARD" | "PUBLIC_CHOICE"): string {
  return getLifecycleStageRouteForProfile(profile)
    .map((stageId) => getInitiativeLifecycleStageDefinition(stageId)?.label ?? stageId)
    .join(" → ");
}

describe("HU-AI-02C platform knowledge catalog", () => {
  it("keeps a backward-compatible corpus version and module contract", () => {
    assert.equal(PLATFORM_KNOWLEDGE_VERSION, "hu-platform-knowledge-1.3.1");
    assert.ok(PLATFORM_KNOWLEDGE_MODULES.length > 34);
    for (const module of PLATFORM_KNOWLEDGE_MODULES) {
      assert.equal(typeof module.moduleId, "string");
      assert.equal(typeof module.content, "string");
      assert.ok(module.keywords.length > 0);
      assert.ok(module.surfaces === "all" || module.surfaces.length > 0);
      assert.equal(module.status, "active");
      assert.ok(module.revision >= 1);
    }
  });

  it("has unique ids, valid relationships, visibility, sources, and intents", () => {
    const ids = PLATFORM_KNOWLEDGE_MODULES.map((module) => module.moduleId);
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(new Set(PLATFORM_KNOWLEDGE_INTENT_IDS).size, PLATFORM_KNOWLEDGE_INTENT_IDS.length);
    const intentSet = new Set<string>(PLATFORM_KNOWLEDGE_INTENT_IDS);

    for (const module of PLATFORM_KNOWLEDGE_MODULES) {
      assert.ok(module.visibility === "public" || module.visibility === "participant");
      assert.notEqual(module.visibility, "administrator");
      assert.ok(module.sourceRefs.length > 0);
      assert.ok(module.intentIds.length > 0);
      assert.ok(module.audiences.length > 0);
      for (const intentId of module.intentIds) {
        assert.ok(intentSet.has(intentId));
      }
      for (const relatedId of module.relatedModuleIds ?? []) {
        assert.ok(ids.includes(relatedId), `${module.moduleId} related ${relatedId}`);
      }
      if (module.replacedByModuleId) {
        assert.ok(ids.includes(module.replacedByModuleId));
      }
      for (const stageId of module.stageIds ?? []) {
        assert.ok(STAGE_IDS.has(stageId), stageId);
      }
      for (const profile of module.lifecycleProfiles ?? []) {
        assert.ok(profile === "STANDARD" || profile === "PUBLIC_CHOICE");
      }
      for (const workflow of module.workflows ?? []) {
        assert.ok(module.intentIds.includes(workflow.intentId as PlatformKnowledgeIntentId));
        assert.ok(fs.existsSync(routePage(workflow.startRoute)), workflow.startRoute);
      }
    }
  });

  it("aligns lifecycle prose with the canonical profile routes", () => {
    const overview = PLATFORM_KNOWLEDGE_MODULES.find((module) => module.moduleId === "lifecycle_overview");
    const revision = PLATFORM_KNOWLEDGE_MODULES.find((module) => module.moduleId === "lifecycle_revision");
    const proposal = PLATFORM_KNOWLEDGE_MODULES.find((module) => module.moduleId === "lifecycle_proposal");
    const petition = PLATFORM_KNOWLEDGE_MODULES.find((module) => module.moduleId === "lifecycle_petition");
    const publicChoice = PLATFORM_KNOWLEDGE_MODULES.find((module) => module.moduleId === "public_choice");
    assert.ok(overview && revision && proposal && petition && publicChoice);

    const standard = routeSentence("STANDARD");
    const publicChoiceRoute = routeSentence("PUBLIC_CHOICE");
    assert.match(overview.content, new RegExp(standard.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(overview.content, new RegExp(publicChoiceRoute.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.equal(standard.includes("Revision"), false);
    assert.doesNotMatch(overview.content, /Improvement Proposals → Revision/);
    assert.match(revision.content, /not a navigable|not a route stage/i);
    assert.doesNotMatch(revision.content, /Next stage: Petition/);
    assert.match(proposal.content, /Submit Proposal/);
    assert.match(proposal.content, /does not edit the Initiative text/);
    assert.doesNotMatch(proposal.content, /next stage is Revision/i);

    assert.deepEqual(publicChoice.stageIds, [...getLifecycleStageRouteForProfile("PUBLIC_CHOICE")]);

    const slotSource = fs.readFileSync(
      path.join(REPO_ROOT, "apps/api/src/modules/initiative-petition-slots/petition-slot.service.ts"),
      "utf8",
    );
    const slotLimit = /export const PETITION_SLOT_LIMIT = (\d+)/.exec(slotSource);
    assert.ok(slotLimit);
    assert.match(petition.content, new RegExp(`at most ${slotLimit[1]}`));
    assert.match(petition.content, /working draft/i);
    assert.match(petition.content, /Withdraw Signature/);
  });

  it("registers knowledge sentences in English without publishing or refreshing a translation", () => {
    const english = readEnglishCatalog();
    const referenced = new Set<string>();
    for (const module of PLATFORM_KNOWLEDGE_MODULES) {
      for (const key of module.labelKeys ?? []) referenced.add(key);
      for (const workflow of module.workflows ?? []) {
        for (const key of workflow.labelKeys) referenced.add(key);
      }
      for (const source of module.sourceRefs) {
        if (source.kind === "catalog_key") referenced.add(source.ref);
        if (source.kind === "route") {
          assert.ok(fs.existsSync(routePage(source.ref)), source.ref);
        }
      }
    }
    for (const key of referenced) {
      assert.equal(catalogLeaf(english, key) !== null, true, key);
    }
    const absent: string[] = [];
    for (const proposal of PLATFORM_KNOWLEDGE_ANSWER_KEY_MANIFEST) {
      const registered = catalogLeaf(english, proposal.key);
      if (registered === null) {
        absent.push(proposal.key);
        continue;
      }
      assert.equal(registered.trim().length > 0, true, proposal.key);
    }
    assert.deepEqual(absent, ["platformKnowledge.coverage.membership.alias.4"]);
    const registeredKey = PLATFORM_KNOWLEDGE_ANSWER_KEY_MANIFEST[0];
    assert.ok(registeredKey);
    const registeredEnglish = catalogLeaf(english, registeredKey.key) ?? "";
    const untranslated = resolveLocalizedKnowledgeText({
      locale: "ar",
      key: registeredKey.key,
      english: registeredEnglish,
      published: null,
    });
    assert.equal(untranslated.status, "english_fallback");
    assert.equal(untranslated.text, registeredEnglish);
    const stale = resolveLocalizedKnowledgeText({
      locale: "ar",
      key: registeredKey.key,
      english: registeredEnglish,
      published: {
        locale: "ar",
        values: { [registeredKey.key]: "نص منشور قديم" },
        fingerprints: { [registeredKey.key]: "stale-fingerprint" },
      },
    });
    assert.equal(stale.status, "english_fallback");
    assert.equal(stale.direction, "ltr");
  });

  it("retrieves author access, account security, and volunteer knowledge", () => {
    const author = retrievePlatformKnowledge({
      instructions: "How can I become an author?",
      surfaceId: "workspace",
    });
    assert.ok(author.moduleIds.includes("blog_author_access"));
    assert.equal(author.platformKnowledgeVersion, PLATFORM_KNOWLEDGE_VERSION);

    const account = retrievePlatformKnowledge({
      instructions: "How do I reset my password?",
      surfaceId: "workspace",
    });
    assert.ok(account.moduleIds.includes("account_security"));

    const volunteer = retrievePlatformKnowledge({
      instructions: "How do I volunteer?",
      surfaceId: "workspace",
    });
    assert.ok(volunteer.moduleIds.includes("volunteer"));

    const ally = retrievePlatformKnowledge({
      instructions: "What is an Active Ally?",
      surfaceId: "workspace",
    });
    assert.ok(ally.moduleIds.includes("allies"));
    assert.equal(ally.moduleIds.includes("civic_archive"), false);
    assert.ok(ally.moduleIds.length <= 6);
  });

  it("does not describe editorial review as a future surface or seed categories as exhaustive", () => {
    const author = PLATFORM_KNOWLEDGE_MODULES.find((module) => module.moduleId === "blog_author_access");
    const blog = PLATFORM_KNOWLEDGE_MODULES.find((module) => module.moduleId === "blog_publishing");
    assert.ok(author && blog);
    assert.doesNotMatch(author.content, /future Administration/);
    assert.match(author.content, /\/workspace\/editorial/);
    assert.doesNotMatch(blog.content, /Current publication categories/);
    assert.match(blog.content, /further categories can exist/);
  });
});
