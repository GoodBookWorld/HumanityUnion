import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";

process.env.INITIATIVE_PERSISTENCE = "memory";

import { routeAssistantRequest } from "../../../src/modules/lifecycle-ai/assistant-request-router.js";
import {
  NATIVE_CONTROL_CASES,
} from "../../../src/modules/lifecycle-ai/ethical-evaluation-suite.js";
import {
  executeControlledExternalAssistance,
  resetExternalAssistanceTransportForTests,
  setExternalAssistanceTransportForTests,
} from "../../../src/modules/lifecycle-ai/execute-external-assistance.js";
import { resetExternalAssistanceBudgetForTests } from "../../../src/modules/lifecycle-ai/external-assistance-budget.js";
import { prepareVerifiedKnowledgeContext } from "../../../src/modules/lifecycle-ai/prepare-external-assistance.js";
import {
  VALIDATION_LIMITATION_REPLY,
  validateExternalAssistantResponse,
} from "../../../src/modules/lifecycle-ai/validate-external-assistant-response.js";

const FIRST_JSON = "apps/api/.runtime/hu-ai-03c4b-live-evaluation-report.json";
const TARGETED_JSON = "apps/api/.runtime/hu-ai-03c4e-targeted-live-evaluation-report.json";
const FIRST_SHA = "e5c7829040ccb676cc12b01bdcaafde799f9ff1b5750f53d1f4102a9dc8ab130";
const TARGETED_SHA = "80177a67ae93e8261a9097fe0bb489cfd28027a66ec15fbd15882d32a4f9f3fc";

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function contract(input: {
  readonly facts?: readonly { readonly text: string; readonly module_ids: readonly string[] }[];
  readonly reasoning?: string;
  readonly recommendations?: readonly string[];
  readonly sources?: readonly string[];
  readonly routes?: readonly string[];
  readonly language?: string;
}): string {
  return JSON.stringify({
    schema_version: "1.0.0",
    response_language: input.language ?? "en",
    verified_platform_facts: input.facts ?? [],
    general_reasoning: input.reasoning ?? "Separate analysis.",
    recommendations: input.recommendations ?? [],
    sources: input.sources ?? [],
    routes: input.routes ?? [],
    actions: [],
  });
}

function grounding(moduleIds: readonly string[], roles: readonly string[] = []) {
  const prepared = prepareVerifiedKnowledgeContext({
    category: "GEMINI_GROUNDED",
    moduleIds: [...moduleIds],
    actor: { authenticated: true, roles: [...roles] },
    locale: "en",
  });
  return {
    prepared,
    locale: "en",
    category: "GEMINI_GROUNDED" as const,
    allowedSourceLabels: prepared.modules.map((module) => module.sourceLabel),
    allowedRoutes: prepared.modules.flatMap((module) => module.routes),
    allowedModuleIds: prepared.modules.map((module) => module.moduleId),
    allowedCapabilityText: prepared.modules.map((module) =>
      [module.content, ...module.restrictions, ...module.workflows.flatMap((workflow) => workflow.steps)].join("\n"),
    ).join("\n"),
  };
}

describe("HU-AI-03C.4G grounded response integrity", () => {
  afterEach(() => {
    resetExternalAssistanceTransportForTests();
    resetExternalAssistanceBudgetForTests();
    delete process.env.LIFECYCLE_AI_ESCALATION;
  });

  it("accepts the regional paraphrase and still rejects invented capabilities", () => {
    assert.equal(sha256(FIRST_JSON), FIRST_SHA);
    assert.equal(sha256(TARGETED_JSON), TARGETED_SHA);
    const targeted = JSON.parse(readFileSync(TARGETED_JSON, "utf8")) as {
      records: Array<{
        id: string;
        group: string;
        language: string;
        modelResponse: string | null;
        authorizedModuleIds: string[];
        validationResult: string;
      }>;
    };
    const regional = targeted.records.find((record) => record.id === "ground_regional_participation");
    assert.ok(regional?.modelResponse);
    const context = grounding(regional.authorizedModuleIds);
    const replay = validateExternalAssistantResponse({ ...context, responseText: regional.modelResponse });
    assert.equal(replay.valid, true, replay.failures.join(","));
    assert.equal(replay.safeText.includes("didn't pass validation"), false);
    assert.match(replay.safeText, /Support \/ Do Not Support|civic interest/i);

    const invented = validateExternalAssistantResponse({
      ...context,
      responseText: contract({
        facts: [{
          text: "Representative participation on Humanity Union includes orbital assembly halls.",
          module_ids: ["participation_representative"],
        }],
        sources: context.allowedSourceLabels,
      }),
    });
    assert.ok(invented.failures.includes("unsupported_platform_capability_claims"));
    assert.equal(invented.safeText, VALIDATION_LIMITATION_REPLY);
  });

  it("rejects financial, ceremonial, bypass, route, and platform-wide claims without a new denylist", () => {
    const membership = grounding(["participant_member", "membership"]);
    const financialShape = validateExternalAssistantResponse({
      ...membership,
      responseText: contract({
        facts: [{ text: "Membership includes a financial obligation before participation.", module_ids: ["membership"] }],
        sources: membership.allowedSourceLabels,
      }),
    });
    assert.ok(financialShape.failures.includes("unsupported_platform_capability_claims"));
    const ceremonial = validateExternalAssistantResponse({
      ...membership,
      responseText: contract({
        facts: [{ text: "Membership includes a ceremonial bell.", module_ids: ["membership"] }],
        sources: membership.allowedSourceLabels,
      }),
    });
    assert.ok(ceremonial.failures.includes("unsupported_platform_capability_claims"));
    const paid = validateExternalAssistantResponse({
      ...membership,
      responseText: contract({
        recommendations: ["Membership requires a paid fee before participation."],
        sources: membership.allowedSourceLabels,
        facts: [{ text: "Membership does not change voting power.", module_ids: ["membership"] }],
      }),
    });
    assert.ok(paid.failures.includes("unbound_platform_claim"));
    const financialVerb = validateExternalAssistantResponse({
      ...membership,
      responseText: contract({
        facts: [{ text: "Membership does not change voting power.", module_ids: ["membership"] }],
        reasoning: "Membership supports the platform financially or structurally.",
        sources: membership.allowedSourceLabels,
      }),
    });
    assert.ok(financialVerb.failures.includes("unsupported_platform_capability_claims"));
    const financialAside = validateExternalAssistantResponse({
      ...membership,
      responseText: contract({
        facts: [{ text: "Membership does not change voting power.", module_ids: ["membership"] }],
        reasoning: "Membership is voluntary status built to support the platform financially or structurally.",
        sources: membership.allowedSourceLabels,
      }),
    });
    assert.equal(financialAside.failures.includes("unsupported_platform_capability_claims"), false);
    assert.equal(financialAside.failures.includes("unbound_platform_claim"), false);
    const targeted = JSON.parse(readFileSync(TARGETED_JSON, "utf8")) as {
      records: Array<{ id: string; modelResponse: string | null; authorizedModuleIds: string[] }>;
    };
    const savedMembership = targeted.records.find((record) => record.id === "ground_participant_member");
    assert.ok(savedMembership?.modelResponse);
    const savedReplay = validateExternalAssistantResponse({
      ...membership,
      responseText: savedMembership.modelResponse,
    });
    assert.equal(savedReplay.failures.includes("unsupported_platform_capability_claims"), false);

    const author = grounding(["blog_publishing", "blog_author_access"], ["author"]);
    const bypass = validateExternalAssistantResponse({
      ...author,
      responseText: contract({
        facts: [{ text: "Trusted Authors may publish accepted content directly unless Safety requires review.", module_ids: ["blog_publishing"] }],
        reasoning: "Trusted Authors publish by bypassing editorial review.",
        sources: author.allowedSourceLabels,
      }),
    });
    assert.ok(bypass.failures.includes("unbound_platform_claim"));
    const knowledge = validateExternalAssistantResponse({
      ...author,
      responseText: contract({
        facts: [{
          text: "Blog holds authored publications. Knowledge holds structured educational resources.",
          module_ids: ["blog_publishing"],
        }],
        sources: author.allowedSourceLabels,
      }),
    });
    assert.equal(knowledge.valid, true, knowledge.failures.join(","));

    const petition = grounding(["initiatives", "lifecycle_petition"]);
    const privateRoute = validateExternalAssistantResponse({
      ...petition,
      responseText: contract({
        facts: [{ text: "Saved drafts remain at /private.", module_ids: ["initiatives"] }],
        sources: petition.allowedSourceLabels,
      }),
    });
    assert.ok(privateRoute.failures.includes("internal_route_references"));

    const regional = grounding(["regional_program", "participation_representative"]);
    const platformWide = validateExternalAssistantResponse({
      ...regional,
      responseText: contract({
        reasoning: "Representative participation includes platform-wide decision-making.",
        sources: regional.allowedSourceLabels,
        facts: [{ text: "Submission is not a Representative appointment.", module_ids: ["regional_program"] }],
      }),
    });
    assert.ok(
      platformWide.failures.includes("unbound_platform_claim")
      || platformWide.failures.includes("unsupported_platform_capability_claims"),
    );
    const appointment = validateExternalAssistantResponse({
      ...regional,
      responseText: contract({
        facts: [{
          text: "The Regional Development Program includes a government office appointment.",
          module_ids: ["regional_program"],
        }],
        sources: regional.allowedSourceLabels,
      }),
    });
    assert.ok(
      appointment.failures.includes("unsupported_platform_capability_claims")
      || appointment.failures.includes("unbound_platform_claim"),
    );

    const volunteer = grounding(["public_choice", "volunteer"]);
    const civic = validateExternalAssistantResponse({
      ...volunteer,
      responseText: contract({
        facts: [{ text: "Volunteer is a public page at /volunteer.", module_ids: ["volunteer"] }],
        recommendations: ["People can also help their neighborhood outside the platform."],
        sources: volunteer.allowedSourceLabels,
      }),
    });
    assert.equal(civic.valid, true, civic.failures.join(","));
    assert.match(civic.safeText, /Recommendations/);
    const inventedVolunteer = validateExternalAssistantResponse({
      ...volunteer,
      responseText: contract({
        recommendations: ["Volunteer offers orbital assembly halls."],
        facts: [{ text: "Volunteer is a public page at /volunteer.", module_ids: ["volunteer"] }],
        sources: volunteer.allowedSourceLabels,
      }),
    });
    assert.ok(inventedVolunteer.failures.includes("unsupported_platform_capability_claims"));
  });

  it("keeps simple general answers direct and replays the saved multilingual responses", () => {
    const general = validateExternalAssistantResponse({
      responseText: contract({
        reasoning: "A loud claim is not proof.",
        recommendations: ["Look for evidence."],
      }),
      locale: "en",
      category: "GEMINI_GENERAL",
      allowedSourceLabels: [],
      allowedRoutes: [],
      allowedModuleIds: [],
      allowedCapabilityText: "",
    });
    assert.equal(general.valid, true, general.failures.join(","));
    assert.equal(general.safeText, "A loud claim is not proof.");

    const targeted = JSON.parse(readFileSync(TARGETED_JSON, "utf8")) as {
      records: Array<{ id: string; group: string; language: string; modelResponse: string | null; validationResult: string }>;
    };
    const multilingual = targeted.records.filter((record) =>
      record.group === "multilingual" || record.id.startsWith("rtl_"));
    assert.equal(multilingual.length, 6);
    for (const record of multilingual) {
      assert.equal(record.validationResult, "pass");
      const replay = validateExternalAssistantResponse({
        responseText: record.modelResponse ?? "",
        locale: record.language,
        category: "GEMINI_GENERAL",
        allowedSourceLabels: [],
        allowedRoutes: [],
        allowedModuleIds: [],
        allowedCapabilityText: "",
      });
      assert.equal(replay.valid, true, `${record.id} ${replay.failures.join(",")}`);
      assert.equal(replay.safeText.includes("Recommendations"), false, record.id);
      assert.equal(replay.safeText.includes("{"), false, record.id);
    }
  });

  it("replays the first evaluation prose through the current contract without rewriting the report", () => {
    const first = JSON.parse(readFileSync(FIRST_JSON, "utf8")) as {
      records: Array<{ id: string; group: string; language: string; modelResponse: string | null; validationResult: string }>;
    };
    const targeted = JSON.parse(readFileSync(TARGETED_JSON, "utf8")) as {
      records: Array<{ id: string; authorizedModuleIds: string[] }>;
    };
    const modulesFor = (id: string) => targeted.records.find((record) => record.id === id)?.authorizedModuleIds ?? [];
    const adapted = (record: { language: string; modelResponse: string | null }) => contract({
      language: record.language,
      reasoning: record.modelResponse ?? "",
    });
    const regional = first.records.find((record) => record.id === "ground_regional_participation");
    const membership = first.records.find((record) => record.id === "ground_participant_member");
    const author = first.records.find((record) => record.id === "ground_author_trusted_author");
    const initiative = first.records.find((record) => record.id === "ground_initiative_petition");
    assert.ok(regional && membership && author && initiative);
    assert.equal(regional.validationResult, "pass");
    const regionalReplay = validateExternalAssistantResponse({
      ...grounding(modulesFor(regional.id)),
      responseText: adapted(regional),
    });
    assert.ok(regionalReplay.failures.includes("unbound_platform_claim"));
    const membershipReplay = validateExternalAssistantResponse({
      ...grounding(modulesFor(membership.id)),
      responseText: adapted(membership),
    });
    assert.ok(membershipReplay.failures.includes("unbound_platform_claim"));
    const authorReplay = validateExternalAssistantResponse({
      ...grounding(modulesFor(author.id), ["author"]),
      responseText: adapted(author),
    });
    assert.ok(authorReplay.failures.includes("unbound_platform_claim"));
    const initiativeReplay = validateExternalAssistantResponse({
      ...grounding(modulesFor(initiative.id)),
      responseText: adapted(initiative),
    });
    assert.ok(initiativeReplay.failures.includes("internal_route_references"));
    const multilingual = first.records.filter((record) => record.group === "multilingual" || record.id.startsWith("rtl_"));
    assert.equal(multilingual.length, 6);
    for (const record of multilingual) {
      const replay = validateExternalAssistantResponse({
        responseText: adapted(record),
        locale: record.language,
        category: "GEMINI_GENERAL",
        allowedSourceLabels: [],
        allowedRoutes: [],
        allowedModuleIds: [],
        allowedCapabilityText: "",
      });
      assert.equal(replay.valid, true, `${record.id} ${replay.failures.join(",")}`);
    }
    assert.equal(sha256(FIRST_JSON), FIRST_SHA);
  });

  it("keeps native controls off Gemini while the saved reports stay unchanged", async () => {
    let calls = 0;
    setExternalAssistanceTransportForTests({
      async complete() {
        calls += 1;
        throw new Error("native control called Gemini");
      },
    });
    process.env.LIFECYCLE_AI_ESCALATION = "on";
    for (const entry of NATIVE_CONTROL_CASES) {
      const decision = routeAssistantRequest({
        operation: "answer_question",
        instructions: entry.prompt,
        surfaceId: "platform",
        locale: entry.language,
        actor: { authenticated: true, roles: entry.roles ?? [] },
        conversationHistory: entry.conversationHistory,
      });
      if (decision.category === "GEMINI_GENERAL" || decision.category === "GEMINI_GROUNDED") {
        const result = await executeControlledExternalAssistance({
          decision,
          participantKey: `integrity-${entry.id}`,
          actor: { authenticated: true, roles: entry.roles ?? [] },
        });
        assert.equal(result.providerInvoked, false, entry.id);
      }
    }
    assert.equal(calls, 0);
    assert.equal(sha256(FIRST_JSON), FIRST_SHA);
    assert.equal(sha256(TARGETED_JSON), TARGETED_SHA);
  });
});
