import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  getLifecycleStageRouteForProfile,
} from "@hu/types";

import { PLATFORM_KNOWLEDGE_ANSWER_KEY_MANIFEST } from "../../../src/modules/lifecycle-ai/platform-knowledge/localization-answer-key-manifest.js";
import { PLATFORM_KNOWLEDGE_MODULES } from "../../../src/modules/lifecycle-ai/platform-knowledge/catalog.js";
import { retrievePlatformKnowledge } from "../../../src/modules/lifecycle-ai/platform-knowledge/retrieve-platform-knowledge.js";

function ids(instructions: string, surfaceId?: string, stageId?: string): readonly string[] {
  return retrievePlatformKnowledge({ instructions, surfaceId, stageId }).moduleIds;
}

describe("HU-AI-02D knowledge retrieval", () => {
  it("keeps the primary module inside the six-module cap across surfaces", () => {
    for (const surfaceId of ["workspace", "initiatives", "initiative"]) {
      const found = ids("How can I become an author?", surfaceId, surfaceId === "initiative" ? "initiative" : undefined);
      assert.ok(found.includes("blog_author_access"), surfaceId);
      assert.ok(found.length <= 6);
    }

    assert.ok(ids("I want to write for the blog", "initiatives").includes("blog_author_access"));
    assert.ok(ids("How do I reset my password?", "workspace").includes("account_security"));
    assert.ok(ids("How do I change my email address?", "initiatives").includes("account_security"));
    assert.ok(ids("What is Public Choice?", "workspace").includes("public_choice"));
    assert.ok(ids("How do I withdraw my vote?", "discussion").includes("public_choice"));
    assert.ok(
      ids("How do I apply for the Regional Development Program?", "initiatives").includes(
        "regional_program",
      ),
    );
  });

  it("separates similar words and reports a gap without a false procedure", () => {
    const platformSupport = ids("How can I support the platform?", "petition");
    assert.ok(platformSupport.includes("support"));
    assert.ok(platformSupport.length <= 6);

    const unrelated = ids("Give me a movie recommendation for tonight.");
    assert.deepEqual(unrelated.includes("regional_program"), false);
    assert.deepEqual(unrelated.includes("lifecycle_petition"), false);
    assert.ok(unrelated.includes("assistant_capabilities"));
    assert.ok(unrelated.length <= 6);
  });

  it("still derives both lifecycle routes and covers the answer manifest", () => {
    assert.equal(getLifecycleStageRouteForProfile("STANDARD").length, 12);
    assert.equal(getLifecycleStageRouteForProfile("PUBLIC_CHOICE").length, 4);
    assert.equal(getLifecycleStageRouteForProfile("STANDARD").includes("revision"), false);
    assert.equal(PLATFORM_KNOWLEDGE_MODULES.length, 46);
    assert.ok(PLATFORM_KNOWLEDGE_ANSWER_KEY_MANIFEST.length >= 24);
    const publicChoice = PLATFORM_KNOWLEDGE_MODULES.find((module) => module.moduleId === "public_choice");
    assert.match(publicChoice?.content ?? "", /dynamic indicator of public trust/);
    assert.match(publicChoice?.content ?? "", /not official election results/);
  });
});
