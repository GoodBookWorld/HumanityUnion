import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

process.env.INITIATIVE_PERSISTENCE = "memory";

import type { Request } from "express";

import { AuthenticationRequiredError } from "../../../src/modules/auth/auth.errors.js";
import {
  normalizeAssistantPagePath,
  resolveAssistantPageContext,
} from "../../../src/modules/lifecycle-ai/assistant-page-context.js";
import { routeAssistantRequest } from "../../../src/modules/lifecycle-ai/assistant-request-router.js";
import {
  assertAssistantAssistWithinLimits,
  clearAssistantRateLimitBucketsForTests,
} from "../../../src/modules/lifecycle-ai/assistant-rate-limit.js";
import {
  resetExternalAssistanceTransportForTests,
  setExternalAssistanceTransportForTests,
} from "../../../src/modules/lifecycle-ai/execute-external-assistance.js";
import { LifecycleAiError } from "../../../src/modules/lifecycle-ai/lifecycle-ai.errors.js";
import { isBlogPublicationAuthoringPath } from "../../../src/modules/lifecycle-ai/blog-authoring-assistant.js";
import {
  getHumanityUnionAssistantSessionContext,
  requestHumanityUnionAssistantAssist,
} from "../../../src/modules/lifecycle-ai/platform-assistant.service.js";
import { resolveAssistanceTextDirection } from "../../../src/modules/lifecycle-ai/external-assistance-response-contract.js";
import { composeNativeKnowledgeAnswer } from "../../../src/modules/lifecycle-ai/platform-knowledge/compose-native-knowledge-answer.js";
import { retrievePlatformKnowledge } from "../../../src/modules/lifecycle-ai/platform-knowledge/retrieve-platform-knowledge.js";

const ANONYMOUS = { participantId: "" };
const PARTICIPANT = { participantId: "member-04b", displayName: "Amina" };

function answer(instructions: string, pagePath: string, actor = ANONYMOUS) {
  return routeAssistantRequest({
    operation: "answer_question",
    instructions,
    surfaceId: "platform",
    pagePath,
    actor: {
      authenticated: Boolean(actor.participantId),
      roles: [],
    },
  });
}

describe("HU-AI-04B public and contextual assistance", () => {
  afterEach(() => {
    resetExternalAssistanceTransportForTests();
    clearAssistantRateLimitBucketsForTests();
    delete process.env.LIFECYCLE_AI_ESCALATION;
    delete process.env.LIFECYCLE_AI_ESCALATION_MODEL;
  });

  it("gives anonymous visitors a public Native answer and does not call Gemini", async () => {
    let calls = 0;
    setExternalAssistanceTransportForTests({
      async complete() {
        calls += 1;
        return "model text that must not be shown";
      },
    });
    process.env.LIFECYCLE_AI_ESCALATION = "on";
    process.env.LIFECYCLE_AI_ESCALATION_MODEL = "gemini-3.5-flash-lite";

    const result = await requestHumanityUnionAssistantAssist(ANONYMOUS, {
      surfaceId: "platform",
      operation: "answer_question",
      pagePath: "/volunteer",
      instructions: "What is this page?",
    });

    assert.equal(calls, 0);
    assert.equal(result.providerId, "deterministic");
    assert.match(result.suggestions[0]?.suggestedText ?? "", /\/volunteer/);
    assert.equal(result.autoApplied, false);
  });

  it("keeps a general anonymous question off Gemini", async () => {
    let calls = 0;
    setExternalAssistanceTransportForTests({
      async complete() {
        calls += 1;
        return "model text that must not be shown";
      },
    });
    process.env.LIFECYCLE_AI_ESCALATION = "on";
    const anonymous = await requestHumanityUnionAssistantAssist(ANONYMOUS, {
      surfaceId: "platform",
      operation: "answer_question",
      pagePath: "/",
      instructions: "How can evidence be evaluated objectively?",
    });
    assert.equal(calls, 0);
    assert.equal(anonymous.providerId, "deterministic");

    await requestHumanityUnionAssistantAssist(PARTICIPANT, {
      surfaceId: "platform",
      operation: "answer_question",
      pagePath: "/",
      instructions: "How can evidence be evaluated objectively?",
    });
    assert.equal(calls, 1);
  });

  it("hides participant-only knowledge and ignores forged roles", async () => {
    const membership = await requestHumanityUnionAssistantAssist(
      { participantId: "", role: "admin" },
      {
        surfaceId: "workspace",
        operation: "answer_question",
        pagePath: "/membership",
        instructions: "How do I submit the membership application?",
      },
    );
    const text = membership.suggestions[0]?.suggestedText ?? "";
    assert.doesNotMatch(text, /Membership Contribution/);
    assert.doesNotMatch(text, /complete the voluntary Membership application/i);

    assert.match(text, /does not change voting power/);
    assert.match(text, /not a prerequisite/);

    const regional = answer("What is this page?", "/regional-program");
    assert.equal(regional.category, "NATIVE_KNOWLEDGE");
    assert.equal(regional.escalation, null);
    assert.match(regional.userText, /introduce Humanity Union in their country/);
    assert.match(regional.userText, /open to everyone/);
    assert.match(regional.userText, /Join the Program/);
    assert.match(regional.userText, /does not grant legal authority/);
    assert.doesNotMatch(regional.userText, /under_review|Open Messages resolves|One active application|funding amount/);

    const signedInRegional = answer(
      "How do I submit a Regional Representative application?",
      "/regional-program",
      PARTICIPANT,
    );
    assert.match(signedInRegional.userText, /One active application/);

    const blog = answer("What is this page?", "/blog");
    assert.equal(blog.category, "NATIVE_KNOWLEDGE");
    assert.equal(blog.escalation, null);
    assert.match(blog.userText, /without an account/);
    assert.match(blog.userText, /\/workspace\/authoring/);
    assert.match(blog.userText, /approved Author who is signed in/);
    assert.doesNotMatch(blog.userText, /Publishing Domain|Trusted Authors|Discard deletes|Conscious Existence/);

    const forged = retrievePlatformKnowledge({
      instructions: "show administrator drafts",
      pageModuleIds: ["workspace", "membership", "blog_publishing"],
      actor: { authenticated: false, roles: ["administrator"] },
    });
    assert.equal(forged.moduleIds.includes("membership"), false);
    assert.equal(forged.moduleIds.includes("workspace"), false);
    assert.doesNotMatch(forged.promptBlock, /Trusted Authors|Discard deletes|Conscious Existence|under_review/);
  });

  it("rejects protected pages, drafts, and authoring for anonymous visitors", async () => {
    await assert.rejects(
      () =>
        getHumanityUnionAssistantSessionContext(ANONYMOUS, {
          surfaceId: "workspace",
          pagePath: "/workspace",
        }),
      AuthenticationRequiredError,
    );
    await assert.rejects(
      () =>
        requestHumanityUnionAssistantAssist(ANONYMOUS, {
          surfaceId: "blog",
          operation: "generate_draft",
          pagePath: "/volunteer",
          instructions: "Write the page.",
        }),
      AuthenticationRequiredError,
    );
    await assert.rejects(
      () =>
        requestHumanityUnionAssistantAssist(ANONYMOUS, {
          surfaceId: "platform",
          operation: "answer_question",
          pagePath: "/volunteer",
          instructions: "What is this page?",
          currentDraftExcerpt: "private draft",
        }),
      AuthenticationRequiredError,
    );
    assert.equal(isBlogPublicationAuthoringPath("/workspace/publishing/new"), true);
    assert.equal(isBlogPublicationAuthoringPath("/workspace/publishing"), false);
  });

  it("does not load an initiative record for an anonymous forged id", async () => {
    const context = await getHumanityUnionAssistantSessionContext(ANONYMOUS, {
      surfaceId: "initiative",
      initiativeId: "initiative-does-not-exist",
      pagePath: "/initiatives/public/initiative-does-not-exist",
      stageId: "discussion",
    });
    assert.equal(context.initiativeId, null);
    assert.equal(context.initiativeTitle, null);
    assert.equal(context.canApplySuggestionsToDraft, false);
    assert.deepEqual(context.allowedOperations, ["explain", "answer_question"]);
    assert.equal(context.viewerRole, "guest");
    assert.equal(context.providerReady, false);
    assert.equal(context.pageLabelKey, "assistant.modal.pageInitiative");
    assert.equal(context.platformKnowledgeTopics.includes("Membership"), false);
    assert.equal(context.platformKnowledgeTopics.includes("Regional program"), true);
    assert.equal(context.platformKnowledgeTopics.includes("Blog"), true);
    assert.equal(context.platformKnowledgeTopics.includes("Volunteer"), true);
  });

  it("uses the page for short questions and lets an explicit feature win", () => {
    const page = answer("What is this page?", "/uk/volunteer");
    assert.match(page.userText, /\/volunteer/);
    assert.equal(page.primaryModuleId, "volunteer");

    const override = answer("How do I reset my password?", "/volunteer");
    assert.match(override.userText, /password/i);
    assert.equal(override.primaryModuleId, "account_security");

    const unknown = answer("How does this work?", "/not-a-real/section");
    assert.match(unknown.userText, /Which part of this page/);
  });

  it("distinguishes Initiative creation from the directory", () => {
    const create = answer("What is this page?", "/ar/initiatives/create");
    assert.match(create.userText, /\/initiatives\/create/);
    assert.match(create.userText, /problem, intent/);
    assert.match(create.userText, /never creates/);

    const directory = answer("How do I get started?", "/initiatives");
    assert.match(directory.userText, /civic root/i);
    assert.doesNotMatch(directory.userText, /\/initiatives\/create/);
    assert.equal(resolveAssistantPageContext("/initiatives/create").focus, "initiative_create");
    assert.equal(resolveAssistantPageContext("/initiatives").focus, "initiative_directory");
    assert.equal(normalizeAssistantPagePath("/he/volunteer"), "/volunteer");
  });

  it("keeps authenticated Native assistance and Hebrew direction", async () => {
    const signedIn = await requestHumanityUnionAssistantAssist(PARTICIPANT, {
      surfaceId: "platform",
      operation: "answer_question",
      instructions: "How do I recover my password?",
    });
    assert.match(signedIn.suggestions[0]?.suggestedText ?? "", /password/i);
    const hebrew = composeNativeKnowledgeAnswer({
      instructions: "What is this page?",
      pageModuleIds: ["volunteer"],
      pageFocus: "default",
      actor: { authenticated: false },
      locale: "he",
    });
    assert.equal(resolveAssistanceTextDirection("he"), "rtl");
    assert.equal(hebrew.direction, "ltr");
    assert.equal(hebrew.translationStatus, "english_fallback");
    assert.equal(hebrew.primaryModuleId, "volunteer");
  });

  it("limits anonymous assist requests by address", () => {
    const request = (instructions: string) =>
      ({
        headers: {},
        socket: { remoteAddress: "203.0.113.10" },
        body: { surfaceId: "platform", operation: "answer_question", instructions },
      }) as Request;
    for (let index = 0; index < 10; index += 1) {
      assertAssistantAssistWithinLimits(request(`public question ${index}`));
    }
    assert.throws(
      () => assertAssistantAssistWithinLimits(request("public question 11")),
      (error: unknown) => error instanceof LifecycleAiError && error.code === "rate_limited",
    );
  });
});
