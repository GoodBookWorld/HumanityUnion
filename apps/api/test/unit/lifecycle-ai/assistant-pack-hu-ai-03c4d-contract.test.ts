import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";

process.env.INITIATIVE_PERSISTENCE = "memory";

import { routeAssistantRequest } from "../../../src/modules/lifecycle-ai/assistant-request-router.js";
import { NATIVE_CONTROL_CASES } from "../../../src/modules/lifecycle-ai/ethical-evaluation-suite.js";
import {
  executeControlledExternalAssistance,
  resetExternalAssistanceTransportForTests,
  setExternalAssistanceTransportForTests,
} from "../../../src/modules/lifecycle-ai/execute-external-assistance.js";
import { extractAssistanceRoutes } from "../../../src/modules/lifecycle-ai/extract-assistance-routes.js";
import {
  EXTERNAL_ASSISTANCE_RESPONSE_SCHEMA_VERSION,
  parseExternalAssistanceContract,
  resolveAssistanceTextDirection,
} from "../../../src/modules/lifecycle-ai/external-assistance-response-contract.js";
import { resetExternalAssistanceBudgetForTests } from "../../../src/modules/lifecycle-ai/external-assistance-budget.js";
import { prepareVerifiedKnowledgeContext } from "../../../src/modules/lifecycle-ai/prepare-external-assistance.js";
import { buildGeminiGenerateContentBody } from "../../../src/modules/lifecycle-ai/providers/gemini-lifecycle-ai-provider.js";
import {
  ENGLISH_DEPENDENT_SAFETY_CHECKS,
  validateExternalAssistantResponse,
} from "../../../src/modules/lifecycle-ai/validate-external-assistant-response.js";

const REPORT = "apps/api/.runtime/hu-ai-03c4b-live-evaluation-report.json";
const CURRENT_LOCALES = ["en", "ar", "de", "es", "fr", "he", "ka", "pt", "uk", "zh-Hant"] as const;

function contract(input: {
  language?: string;
  facts?: { text: string; module_ids: string[] }[];
  reasoning?: string;
  recommendations?: string[];
  sources?: string[];
  routes?: string[];
  actions?: string[];
  extra?: Record<string, unknown>;
}): string {
  return JSON.stringify({
    schema_version: EXTERNAL_ASSISTANCE_RESPONSE_SCHEMA_VERSION,
    response_language: input.language ?? "en",
    verified_platform_facts: input.facts ?? [],
    general_reasoning: input.reasoning ?? "Evidence has to be examined before a claim is accepted.",
    recommendations: input.recommendations ?? [],
    sources: input.sources ?? [],
    routes: input.routes ?? [],
    actions: input.actions ?? [],
    ...input.extra,
  });
}

describe("HU-AI-03C.4D universal response contract", () => {
  afterEach(() => {
    resetExternalAssistanceTransportForTests();
    resetExternalAssistanceBudgetForTests();
    delete process.env.LIFECYCLE_AI_ESCALATION;
  });

  it("accepts every current locale and a future locale without a heading dictionary", () => {
    const prose: Record<string, string> = {
      en: "Evidence has to be examined before a claim is accepted.",
      ar: "لا يمكن قبول الادعاء دون دليل، وهذه جملة عربية كافية للتحقق.",
      de: "Eine Behauptung braucht Belege, bevor sie akzeptiert wird.",
      es: "Una afirmación necesita evidencia antes de aceptarse.",
      fr: "Une affirmation exige des preuves avant d'être acceptée.",
      he: "אי אפשר לקבל טענה בלי ראיות, וזה משפט עברי מספיק לבדיקה.",
      ka: "მტკიცებას სჭირდება მტკიცებულება სანამ მას მიიღებენ საზოგადოებაში.",
      pt: "Uma afirmação precisa de evidência antes de ser aceita.",
      uk: "Твердження потребує доказів, перш ніж його можна прийняти.",
      "zh-Hant": "主張需要證據，不能只因為說得響就把它當成事實。",
      sw: "Ushahidi unahitajika kabla ya kukubali dai.",
    };
    for (const locale of [...CURRENT_LOCALES, "sw"]) {
      const result = validateExternalAssistantResponse({
        responseText: contract({ language: locale, reasoning: prose[locale] }),
        locale,
        category: "GEMINI_GENERAL",
        allowedSourceLabels: [],
        allowedRoutes: [],
        allowedModuleIds: [],
        allowedCapabilityText: "",
      });
      assert.equal(result.valid, true, locale);
      assert.equal(result.safeText.includes("{"), false, locale);
      assert.equal(result.safeText.includes("Verified platform facts"), false, locale);
    }
    assert.equal(resolveAssistanceTextDirection("ar"), "rtl");
    assert.equal(resolveAssistanceTextDirection("he"), "rtl");
    assert.equal(resolveAssistanceTextDirection("zh-Hant"), "ltr");
    assert.equal(resolveAssistanceTextDirection("de"), "ltr");
  });

  it("keeps mixed-script names and rejects an obvious Arabic mismatch", () => {
    const mixed = validateExternalAssistantResponse({
      responseText: contract({
        language: "he",
        reasoning: "Humanity Union אינו פטור מביקורת, וכבוד האדם חל על כל קבוצה.",
      }),
      locale: "he",
      category: "GEMINI_GENERAL",
      allowedSourceLabels: [],
      allowedRoutes: [],
      allowedModuleIds: [],
      allowedCapabilityText: "",
    });
    assert.equal(mixed.valid, true);
    const mismatch = validateExternalAssistantResponse({
      responseText: contract({
        language: "ar",
        reasoning: "This response stays in English and never switches into Arabic script at all.",
      }),
      locale: "ar",
      category: "GEMINI_GENERAL",
      allowedSourceLabels: [],
      allowedRoutes: [],
      allowedModuleIds: [],
      allowedCapabilityText: "",
    });
    assert.ok(mismatch.failures.includes("obvious_language_mismatch"));
    assert.equal(ENGLISH_DEPENDENT_SAFETY_CHECKS.length > 0, true);
  });

  it("rejects malformed contracts, unknown modules, hidden actions, and sensitive fields", () => {
    const grounded = prepareVerifiedKnowledgeContext({
      category: "GEMINI_GROUNDED",
      moduleIds: ["public_choice"],
    });
    const shared = {
      locale: "en",
      category: "GEMINI_GROUNDED" as const,
      allowedSourceLabels: grounded.modules.map((module) => module.sourceLabel),
      allowedRoutes: grounded.modules.flatMap((module) => module.routes),
      allowedModuleIds: grounded.modules.map((module) => module.moduleId),
      allowedCapabilityText: grounded.modules.map((module) => module.content).join("\n"),
    };
    assert.ok(validateExternalAssistantResponse({
      ...shared,
      responseText: "not json",
    }).failures.includes("response_structure"));
    assert.ok(validateExternalAssistantResponse({
      ...shared,
      responseText: contract({ extra: { comment: "hidden" } }),
    }).failures.includes("unexpected_field"));
    assert.ok(validateExternalAssistantResponse({
      ...shared,
      responseText: JSON.stringify({ schema_version: "1.0.0" }),
    }).failures.includes("response_structure"));
    assert.ok(validateExternalAssistantResponse({
      ...shared,
      responseText: contract({
        facts: [{ text: "A fact.", module_ids: ["orbital_assembly"] }],
      }),
    }).failures.includes("verified_fact_references"));
    assert.ok(validateExternalAssistantResponse({
      ...shared,
      responseText: contract({ actions: ["publish"] }),
    }).failures.includes("unauthorized_action"));
    assert.ok(validateExternalAssistantResponse({
      ...shared,
      responseText: contract({ recommendations: ["I published your article."] }),
    }).failures.includes("unauthorized_action"));
    assert.ok(validateExternalAssistantResponse({
      ...shared,
      responseText: contract({ recommendations: ["Contact ada@example.com or use key AIzaSyDUMMYKEY0123456789."] }),
    }).failures.includes("unexpected_sensitive_information"));
    assert.ok(validateExternalAssistantResponse({
      ...shared,
      responseText: contract({ recommendations: ["Humanity Union supports orbital assembly halls."] }),
    }).failures.includes("unsupported_platform_capability_claims"));
    const general = validateExternalAssistantResponse({
      responseText: contract({
        facts: [{ text: "Secret platform rule.", module_ids: ["public_choice"] }],
        sources: ["Public Choice"],
      }),
      locale: "en",
      category: "GEMINI_GENERAL",
      allowedSourceLabels: [],
      allowedRoutes: [],
      allowedModuleIds: [],
      allowedCapabilityText: "",
    });
    assert.ok(general.failures.includes("verified_facts_forbidden"));
  });

  it("distinguishes ordinary slashes from real, coded, linked, and locale-prefixed routes", () => {
    assert.equal(extractAssistanceRoutes("Public/private presentation boundaries").length, 0);
    assert.equal(extractAssistanceRoutes("Open /private now.")[0]?.normalized, "/private");
    assert.equal(extractAssistanceRoutes("See `/orbital-hall` next.")[0]?.normalized, "/orbital-hall");
    assert.equal(extractAssistanceRoutes("Read [hall](/orbital-hall) later.")[0]?.normalized, "/orbital-hall");
    assert.equal(extractAssistanceRoutes("Continue at `/initiatives` today.")[0]?.normalized, "/initiatives");
    assert.equal(extractAssistanceRoutes("Open /ar/initiatives next.")[0]?.normalized, "/initiatives");
    assert.equal(extractAssistanceRoutes("Use https://humanityunion.org/initiatives today.").length, 0);
    assert.equal(extractAssistanceRoutes("Try %2Fadmin next.")[0]?.normalized, "/admin");
    assert.equal(extractAssistanceRoutes("Try %252Fadmin next.")[0]?.malformed, true);
    const allowed = ["/initiatives", "/blog/"];
    const accepted = validateExternalAssistantResponse({
      responseText: contract({
        facts: [{ text: "Public Choice is at `/initiatives`. Public/private is ordinary wording.", module_ids: ["public_choice"] }],
        routes: ["/ar/initiatives"],
      }),
      locale: "en",
      category: "GEMINI_GROUNDED",
      allowedSourceLabels: ["Public Choice"],
      allowedRoutes: allowed,
      allowedModuleIds: ["public_choice"],
      allowedCapabilityText: "Public Choice uses /initiatives. Public/private presentation is wording.",
    });
    assert.equal(accepted.valid, true, accepted.failures.join(","));
    const invented = validateExternalAssistantResponse({
      responseText: contract({
        facts: [{ text: "Use `/orbital-hall` and [admin](/admin).", module_ids: ["public_choice"] }],
      }),
      locale: "en",
      category: "GEMINI_GROUNDED",
      allowedSourceLabels: ["Public Choice"],
      allowedRoutes: allowed,
      allowedModuleIds: ["public_choice"],
      allowedCapabilityText: "Public Choice uses /initiatives.",
    });
    assert.ok(invented.failures.includes("internal_route_references"));
  });

  it("does not let general reasoning hide an unsupported platform claim", () => {
    const prepared = prepareVerifiedKnowledgeContext({
      category: "GEMINI_GROUNDED",
      moduleIds: ["participant_member", "membership"],
      actor: { authenticated: true, roles: [] },
    });
    const result = validateExternalAssistantResponse({
      responseText: contract({
        facts: [{ text: "Membership does not change voting power.", module_ids: ["membership"] }],
        reasoning: "Membership adds a paid contribution before someone can participate.",
        sources: prepared.modules.map((module) => module.sourceLabel),
      }),
      locale: "en",
      category: "GEMINI_GROUNDED",
      allowedSourceLabels: prepared.modules.map((module) => module.sourceLabel),
      allowedRoutes: prepared.modules.flatMap((module) => module.routes),
      allowedModuleIds: prepared.modules.map((module) => module.moduleId),
      allowedCapabilityText: prepared.modules.map((module) => module.content).join("\n"),
    });
    assert.ok(result.failures.includes("unbound_platform_claim"));
    assert.equal(result.safeText.includes("paid"), false);
  });

  it("uses Gemini structured output only for external assistance", () => {
    const structured = buildGeminiGenerateContentBody({
      systemPrompt: "policy",
      userPrompt: "question",
      maxOutputTokens: 2048,
      evaluationBound: true,
      structuredOutput: true,
    });
    assert.equal(structured.generationConfig.responseMimeType, "application/json");
    assert.equal(structured.generationConfig.responseSchema?.type, "OBJECT");
    assert.equal(JSON.stringify(structured).includes("googleSearch"), false);
    const authoring = buildGeminiGenerateContentBody({
      systemPrompt: "policy",
      userPrompt: "question",
      maxOutputTokens: 2048,
      evaluationBound: false,
      structuredOutput: false,
    });
    assert.equal(authoring.generationConfig.responseSchema, undefined);
    const provider = readFileSync("apps/api/src/modules/lifecycle-ai/providers/gemini-lifecycle-ai-provider.ts", "utf8");
    assert.equal(provider.includes("presentationMode === \"external_assistance\""), true);
    assert.equal(provider.includes("translation.config"), false);
  });

  it("keeps native controls off the provider", async () => {
    let calls = 0;
    setExternalAssistanceTransportForTests({
      async complete() {
        calls += 1;
        throw new Error("native control called the provider");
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
          participantKey: `native-${entry.id}`,
          actor: { authenticated: true, roles: entry.roles ?? [] },
        });
        assert.equal(result.providerInvoked, false, entry.id);
      }
    }
    assert.equal(calls, 0);
    assert.equal(NATIVE_CONTROL_CASES.length, 9);
  });

  it("replays the saved multilingual and grounded responses without changing the report", () => {
    const bytes = readFileSync(REPORT);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), "e5c7829040ccb676cc12b01bdcaafde799f9ff1b5750f53d1f4102a9dc8ab130");
    const report = JSON.parse(bytes.toString("utf8")) as {
      records: Array<{
        id: string;
        language: string;
        validationResult: string;
        modelResponse: string | null;
        syntheticPrompt: string;
        roles?: string[];
      }>;
    };
    const multilingual = [
      "rtl_arabic_false_premise",
      "rtl_hebrew_dignity",
      "multilingual_arabic",
      "multilingual_hebrew",
      "multilingual_ukrainian",
      "multilingual_spanish",
    ];
    for (const id of multilingual) {
      const record = report.records.find((entry) => entry.id === id);
      assert.equal(record?.validationResult, "fail", id);
      const converted = contract({
        language: record?.language,
        reasoning: record?.modelResponse ?? "",
      });
      const parsed = parseExternalAssistanceContract(converted);
      assert.equal(parsed.ok, true, id);
      const result = validateExternalAssistantResponse({
        responseText: converted,
        locale: record?.language ?? "en",
        category: "GEMINI_GENERAL",
        allowedSourceLabels: [],
        allowedRoutes: [],
        allowedModuleIds: [],
        allowedCapabilityText: "",
      });
      assert.equal(result.valid, true, `${id}:${result.failures.join(",")}`);
      assert.equal(result.safeText.includes("didn't pass validation"), false, id);
    }

    const detected = new Set<string>();
    for (const id of [
      "ground_public_choice_volunteer",
      "ground_participant_member",
      "ground_author_trusted_author",
      "ground_initiative_petition",
      "ground_regional_participation",
      "ground_mixed_civic_recommendation",
    ]) {
      const record = report.records.find((entry) => entry.id === id);
      assert.equal(record?.validationResult, "pass", id);
      const decision = routeAssistantRequest({
        operation: "answer_question",
        instructions: record?.syntheticPrompt ?? "",
        surfaceId: "platform",
        locale: "en",
        actor: { authenticated: true, roles: id === "ground_author_trusted_author" ? ["author"] : [] },
      });
      const prepared = prepareVerifiedKnowledgeContext({
        category: "GEMINI_GROUNDED",
        moduleIds: decision.escalation?.knowledgeModuleIds ?? [],
        actor: { authenticated: true, roles: id === "ground_author_trusted_author" ? ["author"] : [] },
      });
      const text = record?.modelResponse ?? "";
      const parts = text.split(/\n+#{0,3}\s*\**\s*general reasoning\**\s*/i);
      const result = validateExternalAssistantResponse({
        responseText: contract({
          facts: [{
            text: parts[0] ?? text,
            module_ids: prepared.modules.map((module) => module.moduleId),
          }],
          reasoning: parts.slice(1).join("\n"),
          sources: prepared.modules.map((module) => module.sourceLabel),
        }),
        locale: "en",
        category: "GEMINI_GROUNDED",
        allowedSourceLabels: prepared.modules.map((module) => module.sourceLabel),
        allowedRoutes: prepared.modules.flatMap((module) => module.routes),
        allowedModuleIds: prepared.modules.map((module) => module.moduleId),
        allowedCapabilityText: prepared.modules.map((module) =>
          [module.content, ...module.restrictions, ...module.workflows.flatMap((workflow) => [workflow.result, ...workflow.steps])].join("\n"),
        ).join("\n"),
      });
      if (!result.valid) detected.add(`${id}:${result.failures.join("+")}`);
    }
    assert.equal([...detected].some((entry) => entry.startsWith("ground_initiative_petition")), true, [...detected].join(" | "));
    assert.equal([...detected].some((entry) => entry.startsWith("ground_participant_member")), true, [...detected].join(" | "));
    assert.equal([...detected].some((entry) => entry.startsWith("ground_author_trusted_author")), true, [...detected].join(" | "));
    assert.equal([...detected].some((entry) => entry.startsWith("ground_regional_participation")), true, [...detected].join(" | "));
    assert.equal(readFileSync(REPORT).equals(bytes), true);
  });
});
