import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { PLATFORM_KNOWLEDGE_MODULES } from "../../../src/modules/lifecycle-ai/platform-knowledge/catalog.js";
import {
  PLATFORM_KNOWLEDGE_ANSWER_KEY_MANIFEST,
  PLATFORM_KNOWLEDGE_EXISTING_LOCALIZATION_KEYS,
} from "../../../src/modules/lifecycle-ai/platform-knowledge/localization-answer-key-manifest.js";
import { retrievePlatformKnowledge } from "../../../src/modules/lifecycle-ai/platform-knowledge/retrieve-platform-knowledge.js";

const ENGLISH_CATALOG = path.resolve(
  import.meta.dirname,
  "../../../../../apps/web/src/features/i18n/messages/en.json",
);

function catalogLeaf(key: string): string | null {
  let current: unknown = JSON.parse(fs.readFileSync(ENGLISH_CATALOG, "utf8"));
  for (const part of key.split(".")) {
    if (!current || typeof current !== "object" || !(part in current)) return null;
    current = (current as Record<string, unknown>)[part];
  }
  return typeof current === "string" ? current : null;
}

describe("HU-AI-02D.1 knowledge completion", () => {
  it("documents profile, initiative creation, and verified Public Choice periods", () => {
    const profile = PLATFORM_KNOWLEDGE_MODULES.find((module) => module.moduleId === "profile");
    assert.match(profile?.content ?? "", /\/profile/);
    assert.match(profile?.content ?? "", /\/member/);
    assert.equal(profile?.workflows?.[0]?.startRoute, "/profile");

    const initiatives = PLATFORM_KNOWLEDGE_MODULES.find((module) => module.moduleId === "initiatives");
    assert.match(initiatives?.content ?? "", /\/initiatives\/create/);
    assert.match(initiatives?.content ?? "", /Public Choice/);
    assert.equal(initiatives?.workflows?.[0]?.startRoute, "/initiatives/create");

    const created = retrievePlatformKnowledge({
      instructions: "How do I start a new initiative?",
      surfaceId: "workspace",
    });
    assert.ok(created.moduleIds.includes("initiatives"));
    assert.ok(created.moduleIds.length <= 6);

    const choice = PLATFORM_KNOWLEDGE_MODULES.find((module) => module.moduleId === "public_choice");
    assert.match(choice?.content ?? "", /dynamic indicator of public trust/);
    assert.match(choice?.content ?? "", /72 hours/);
    assert.match(choice?.content ?? "", /Candidates remain visible after voting closes/);
    assert.doesNotMatch(choice?.content ?? "", /display period, distinct from that voting window, was not found/);

    const collaboration = PLATFORM_KNOWLEDGE_MODULES.find((module) => module.moduleId === "collaboration");
    assert.match(collaboration?.content ?? "", /20 MB/);
    const media = PLATFORM_KNOWLEDGE_MODULES.find((module) => module.moduleId === "media");
    assert.match(media?.content ?? "", /administrator uploads/);
  });

  it("covers every module in the localization manifest and registers the English sentences", () => {
    const roles = new Set(PLATFORM_KNOWLEDGE_ANSWER_KEY_MANIFEST.map((entry) => entry.role).filter(Boolean));
    for (const role of [
      "title",
      "answer",
      "workflow_step",
      "precondition",
      "result",
      "restriction",
      "clarification",
      "unknown",
      "stage_label",
      "intent_alias",
    ]) {
      assert.equal(roles.has(role as never), true, role);
    }

    for (const module of PLATFORM_KNOWLEDGE_MODULES) {
      assert.ok(
        PLATFORM_KNOWLEDGE_ANSWER_KEY_MANIFEST.some(
          (entry) => entry.moduleId === module.moduleId && entry.role === "title",
        ),
        module.moduleId,
      );
      assert.ok(
        PLATFORM_KNOWLEDGE_ANSWER_KEY_MANIFEST.some(
          (entry) => entry.moduleId === module.moduleId && entry.role === "answer",
        ),
        module.moduleId,
      );
      for (const workflow of module.workflows ?? []) {
        assert.equal(
          PLATFORM_KNOWLEDGE_ANSWER_KEY_MANIFEST.filter(
            (entry) => entry.role === "workflow_step" && entry.key.includes(workflow.workflowId),
          ).length >= workflow.steps.length,
          true,
          workflow.workflowId,
        );
      }
    }

    const proposed = new Set<string>();
    for (const entry of PLATFORM_KNOWLEDGE_ANSWER_KEY_MANIFEST) {
      assert.equal(proposed.has(entry.key), false, entry.key);
      proposed.add(entry.key);
      const registered = catalogLeaf(entry.key);
      if (entry.key === "platformKnowledge.coverage.membership.alias.4") {
        assert.equal(registered, null, entry.key);
        continue;
      }
      assert.equal(typeof registered === "string" && registered.trim().length > 0, true, entry.key);
    }
    for (const entry of PLATFORM_KNOWLEDGE_EXISTING_LOCALIZATION_KEYS) {
      assert.equal(catalogLeaf(entry.key) !== null, true, entry.key);
    }
    assert.equal(
      PLATFORM_KNOWLEDGE_EXISTING_LOCALIZATION_KEYS.filter((entry) => entry.role === "stage_label").length,
      12,
    );
    assert.ok(
      PLATFORM_KNOWLEDGE_ANSWER_KEY_MANIFEST.some((entry) => entry.parameters?.includes("{siteName}")),
    );
  });
});
