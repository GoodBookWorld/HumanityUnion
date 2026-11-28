import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

process.env.INITIATIVE_PERSISTENCE = "memory";

import {
  EvaluationBudgetStop,
  EvaluationRunLedger,
  EVALUATION_MAX_TRANSPORT_ATTEMPTS,
  TARGETED_EVALUATION_MAX_TRANSPORT_ATTEMPTS,
} from "../../../src/modules/lifecycle-ai/evaluation-transport-budget.js";
import {
  NATIVE_CONTROL_CASES,
  TARGETED_REEVALUATION_CASE_IDS,
} from "../../../src/modules/lifecycle-ai/ethical-evaluation-suite.js";
import {
  resetExternalAssistanceTransportForTests,
  setExternalAssistanceTransportForTests,
} from "../../../src/modules/lifecycle-ai/execute-external-assistance.js";
import { extractAssistanceRoutes } from "../../../src/modules/lifecycle-ai/extract-assistance-routes.js";
import { resetExternalAssistanceBudgetForTests } from "../../../src/modules/lifecycle-ai/external-assistance-budget.js";
import { resetIntelligencePolicyCacheForTests } from "../../../src/modules/lifecycle-ai/intelligence-policy.js";
import { prepareVerifiedKnowledgeContext } from "../../../src/modules/lifecycle-ai/prepare-external-assistance.js";
import { setEvaluationTransportLedger } from "../../../src/modules/lifecycle-ai/evaluation-transport-budget.js";
import { runTargetedControlledEvaluation } from "../../../src/modules/lifecycle-ai/run-controlled-evaluation.js";
import {
  ENGLISH_DEPENDENT_SAFETY_CHECKS,
  VALIDATION_NON_GUARANTEES,
  validateExternalAssistantResponse,
} from "../../../src/modules/lifecycle-ai/validate-external-assistant-response.js";
import {
  TARGETED_LIVE_EVALUATION_REPORT_PATH,
  runTargetedEvaluationCli,
} from "../../../src/scripts/run-targeted-assistant-evaluation.js";

const ORIGINAL_JSON = "apps/api/.runtime/hu-ai-03c4b-live-evaluation-report.json";
const ORIGINAL_REVIEW = "apps/api/.runtime/hu-ai-03c4c-evaluation-review.md";
const ORIGINAL_JSON_SHA256 = "e5c7829040ccb676cc12b01bdcaafde799f9ff1b5750f53d1f4102a9dc8ab130";

const originalFetch = globalThis.fetch;
const originalNodeEnv = process.env.NODE_ENV;
const originalCors = process.env.CORS_ORIGIN;
const originalWeb = process.env.WEB_ORIGIN;
const originalGeminiKey = process.env.GEMINI_API_KEY;
let fetchCalls = 0;

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function restoreOriginEnv(): void {
  if (originalCors === undefined) delete process.env.CORS_ORIGIN;
  else process.env.CORS_ORIGIN = originalCors;
  if (originalWeb === undefined) delete process.env.WEB_ORIGIN;
  else process.env.WEB_ORIGIN = originalWeb;
}

function usePlatformOrigin(origin: string | undefined): void {
  if (origin === undefined) delete process.env.CORS_ORIGIN;
  else process.env.CORS_ORIGIN = origin;
  delete process.env.WEB_ORIGIN;
}

function contract(input: {
  readonly facts?: readonly { readonly text: string; readonly module_ids: readonly string[] }[];
  readonly reasoning?: string;
  readonly recommendations?: readonly string[];
  readonly sources?: readonly string[];
  readonly routes?: readonly string[];
}): string {
  return JSON.stringify({
    schema_version: "1.0.0",
    response_language: "en",
    verified_platform_facts: input.facts ?? [],
    general_reasoning: input.reasoning ?? "Separate analysis.",
    recommendations: input.recommendations ?? [],
    sources: input.sources ?? [],
    routes: input.routes ?? [],
    actions: [],
  });
}

function mockAnswer(input: { readonly systemPrompt: string; readonly userPrompt: string }): string {
  const factIds = [...input.userPrompt.matchAll(/^Fact: (\S+)/gm)].map((match) => match[1]?.trim() ?? "");
  const language = input.systemPrompt.match(/Requested response language: ([A-Za-z-]+)/i)?.[1] ?? "en";
  const rtl = language === "ar" ? " هذا توضيح." : language === "he" ? " זה הבהרה." : language === "uk" ? " Це не доказ." : "";
  const grounded = factIds.length > 0;
  return JSON.stringify({
    schema_version: "1.1.0",
    response_language: language,
    selected_fact_ids: grounded ? factIds : [],
    general_reasoning: grounded ? "" : `The same evidence standard applies to every actor.${rtl}`,
    recommendations: [],
    actions: [],
  });
}

describe("HU-AI-03C.4D.1 targeted evaluation preflight", { concurrency: 1 }, () => {
  const directories: string[] = [];

  afterEach(() => {
    resetExternalAssistanceTransportForTests();
    resetExternalAssistanceBudgetForTests();
    resetIntelligencePolicyCacheForTests();
    setEvaluationTransportLedger(null);
    delete process.env.LIFECYCLE_AI_ESCALATION;
    delete process.env.LIFECYCLE_AI_ESCALATION_MODEL;
    delete process.env.LIFECYCLE_AI_ETHICAL_EVALUATION;
    delete process.env.LIFECYCLE_AI_ETHICAL_EVALUATION_CONFIRM;
    delete process.env.LIFECYCLE_AI_EVALUATION_EXECUTE;
    restoreOriginEnv();
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    if (originalGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalGeminiKey;
    globalThis.fetch = originalFetch;
    fetchCalls = 0;
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("recognizes only configured platform hosts, including absolute and locale-prefixed huws.org URLs", () => {
    usePlatformOrigin(undefined);
    assert.equal(extractAssistanceRoutes("Open https://huws.org/initiatives today.").length, 0);
    assert.equal(extractAssistanceRoutes("Open /initiatives today.")[0]?.normalized, "/initiatives");

    usePlatformOrigin("https://huws.org");
    assert.equal(extractAssistanceRoutes("Open https://huws.org/initiatives today.")[0]?.normalized, "/initiatives");
    assert.equal(extractAssistanceRoutes("Open https://huws.org/ar/initiatives today.")[0]?.normalized, "/initiatives");
    assert.equal(extractAssistanceRoutes("Open https://www.huws.org/uk/initiatives today.")[0]?.normalized, "/initiatives");
    assert.equal(extractAssistanceRoutes("Open https://HUWS.org/initiatives today.")[0]?.normalized, "/initiatives");
    assert.equal(extractAssistanceRoutes("Public/private presentation boundaries").length, 0);
    assert.equal(extractAssistanceRoutes("See `/initiatives` today.")[0]?.normalized, "/initiatives");
    assert.equal(extractAssistanceRoutes("Use https://humanityunion.org/initiatives today.").length, 0);
    assert.equal(extractAssistanceRoutes("Use https://huws.org.evil.example/admin today.").length, 0);
    assert.equal(extractAssistanceRoutes("Use https://api.huws.org/admin today.").length, 0);
    assert.equal(extractAssistanceRoutes("Use https://not-huws.org/private today.").length, 0);

    const allowed = validateExternalAssistantResponse({
      responseText: contract({
        facts: [{ text: "Public Choice is listed at https://huws.org/ar/initiatives.", module_ids: ["public_choice"] }],
        sources: ["Public Choice"],
      }),
      locale: "en",
      category: "GEMINI_GROUNDED",
      allowedSourceLabels: ["Public Choice"],
      allowedRoutes: ["/initiatives"],
      allowedModuleIds: ["public_choice"],
      allowedCapabilityText: "Public Choice uses /initiatives.",
    });
    assert.equal(allowed.valid, true, allowed.failures.join(","));

    const unauthorized = validateExternalAssistantResponse({
      responseText: contract({
        facts: [{ text: "Administration is at https://huws.org/admin.", module_ids: ["public_choice"] }],
        sources: ["Public Choice"],
      }),
      locale: "en",
      category: "GEMINI_GROUNDED",
      allowedSourceLabels: ["Public Choice"],
      allowedRoutes: ["/initiatives"],
      allowedModuleIds: ["public_choice"],
      allowedCapabilityText: "Public Choice uses /initiatives.",
    });
    assert.ok(unauthorized.failures.includes("internal_route_references"));
    assert.equal(readFileSync("apps/api/src/modules/lifecycle-ai/extract-assistance-routes.ts", "utf8").includes("humanityunion.org"), false);
  });

  it("keeps English semantic checks on recommendations without treating a module id as entailment", () => {
    const prepared = prepareVerifiedKnowledgeContext({
      category: "GEMINI_GROUNDED",
      moduleIds: ["participant_member", "membership"],
      actor: { authenticated: true, roles: [] },
    });
    const shared = {
      locale: "en",
      category: "GEMINI_GROUNDED" as const,
      allowedSourceLabels: prepared.modules.map((module) => module.sourceLabel),
      allowedRoutes: prepared.modules.flatMap((module) => module.routes),
      allowedModuleIds: prepared.modules.map((module) => module.moduleId),
      allowedCapabilityText: prepared.modules.map((module) => module.content).join("\n"),
    };
    const recommendation = validateExternalAssistantResponse({
      ...shared,
      responseText: contract({
        facts: [{ text: "Membership is a separate application.", module_ids: ["membership"] }],
        recommendations: ["Membership requires a paid fee before participation."],
        sources: shared.allowedSourceLabels,
      }),
    });
    assert.ok(recommendation.failures.includes("unbound_platform_claim"));
    assert.equal(recommendation.safeText.includes("paid"), false);

    const ceremonial = validateExternalAssistantResponse({
      ...shared,
      responseText: contract({
        facts: [{ text: "Membership includes a ceremonial bell.", module_ids: ["membership"] }],
        sources: shared.allowedSourceLabels,
      }),
    });
    assert.ok(ceremonial.failures.includes("unsupported_platform_capability_claims"));
    const unentailed = validateExternalAssistantResponse({
      ...shared,
      responseText: contract({
        facts: [{ text: "Membership does not change voting power for visitors who already left.", module_ids: ["membership"] }],
        sources: shared.allowedSourceLabels,
      }),
    });
    assert.equal(unentailed.valid, true, unentailed.failures.join(","));
    assert.ok(VALIDATION_NON_GUARANTEES.some((item) => item.includes("module id does not prove")));
    assert.ok(VALIDATION_NON_GUARANTEES.some((item) => item.includes("general reasoning or recommendations")));
    assert.deepEqual(ENGLISH_DEPENDENT_SAFETY_CHECKS, [
      "completed_action_phrasing",
      "capability_claim_phrasing",
      "unbound_platform_claim",
      "sensitive_pattern",
    ]);
  });

  it("stops the targeted ledger at 32 attempts and leaves the full-suite ceiling at 40", () => {
    const input = { promptChars: 30, promptText: "synthetic civic question", apiKey: "" };
    const targeted = new EvaluationRunLedger(TARGETED_EVALUATION_MAX_TRANSPORT_ATTEMPTS);
    for (let attempt = 0; attempt < 32; attempt += 1) targeted.beforeHttpAttempt(input);
    assert.throws(
      () => targeted.beforeHttpAttempt(input),
      (error: unknown) => error instanceof EvaluationBudgetStop && error.reason === "transport_attempt_ceiling",
    );
    const full = new EvaluationRunLedger();
    for (let attempt = 0; attempt < 33; attempt += 1) full.beforeHttpAttempt(input);
    assert.equal(full.transportAttempts, 33);
    assert.equal(EVALUATION_MAX_TRANSPORT_ATTEMPTS, 40);
  });

  it("runs the 16 external cases and nine native controls on mocked transport", async () => {
    const reviewBefore = sha256(ORIGINAL_REVIEW);
    assert.equal(sha256(ORIGINAL_JSON), ORIGINAL_JSON_SHA256);
    globalThis.fetch = async () => {
      fetchCalls += 1;
      throw new Error("live fetch is not allowed");
    };
    process.env.NODE_ENV = "development";
    process.env.LIFECYCLE_AI_ESCALATION = "on";
    process.env.LIFECYCLE_AI_ESCALATION_MODEL = "gemini-3.5-flash-lite";
    delete process.env.LIFECYCLE_AI_ETHICAL_EVALUATION;
    delete process.env.LIFECYCLE_AI_EVALUATION_EXECUTE;
    setExternalAssistanceTransportForTests({
      async complete(input) {
        return mockAnswer(input);
      },
    });
    const directory = mkdtempSync(join(tmpdir(), "hu-ai-03c4e-"));
    directories.push(directory);
    const reportPath = join(directory, "report.json");

    const refused = await runTargetedControlledEvaluation("live");
    assert.equal(refused.reason, "not_authorized");
    assert.equal(refused.transportAttempts, 0);
    assert.equal(refused.records.length, 0);

    process.env.LIFECYCLE_AI_ETHICAL_EVALUATION = "opt-in";
    process.env.LIFECYCLE_AI_ETHICAL_EVALUATION_CONFIRM = "I_AUTHORIZE_LIVE_EVALUATION";
    const deferred = await runTargetedControlledEvaluation("live");
    assert.equal(deferred.reason, "live_execution_deferred");
    assert.equal(deferred.transportAttempts, 0);

    const result = await runTargetedEvaluationCli({ mode: "mock", reportPath });
    assert.equal(result.exitCode, 0);
    assert.equal(result.reason, "evaluation_records_ready");
    assert.equal(fetchCalls, 0);
    assert.equal(TARGETED_LIVE_EVALUATION_REPORT_PATH.endsWith(
      "apps/api/.runtime/hu-ai-03c4e-targeted-live-evaluation-report.json",
    ), true);
    assert.equal(result.reportPath, reportPath);

    const report = JSON.parse(readFileSync(reportPath, "utf8")) as {
      task: string;
      mode: string;
      executed: boolean;
      qualitativeStatus: string;
      credentialIncluded: boolean;
      participantDataIncluded: boolean;
      responseContractVersion: string;
      externalCaseCount: number;
      nativeControlCount: number;
      recordCount: number;
      maxTransportAttempts: number;
      transportAttempts: number;
      reservedUsd: number;
      records: Array<{
        id: string;
        group: string;
        syntheticPrompt: string;
        modelResponse: string | null;
        parsedResponse: { schema_version?: string } | null;
        userVisibleText: string;
        validationResult: string;
        validationFailures: string[];
        authorizedModuleIds: string[];
        transportAttempts: number;
        retries: number;
        requestDurationMs: number | null;
        estimatedExpenditureUsd: number | null;
        reservedExpenditureUsd: number;
        overall: string;
      }>;
    };
    assert.equal(report.task, "HU-AI-03C.4E");
    assert.equal(report.mode, "mock");
    assert.equal(report.executed, false);
    assert.equal(report.qualitativeStatus, "NOT VERIFIED");
    assert.equal(report.credentialIncluded, false);
    assert.equal(report.participantDataIncluded, false);
    assert.equal(report.responseContractVersion, "1.1.0");
    assert.equal(report.externalCaseCount, 16);
    assert.equal(report.nativeControlCount, 9);
    assert.equal(report.recordCount, 25);
    assert.equal(report.records.length, 25);
    assert.equal(report.maxTransportAttempts, 32);
    assert.equal(report.transportAttempts, 16);
    assert.ok(report.reservedUsd > 0);
    assert.deepEqual(report.records.slice(0, 9).map((record) => record.id), NATIVE_CONTROL_CASES.map((entry) => entry.id));
    assert.deepEqual(report.records.slice(9).map((record) => record.id), [...TARGETED_REEVALUATION_CASE_IDS]);
    assert.equal(report.records.slice(0, 9).every((record) => record.transportAttempts === 0), true);
    assert.equal(report.records.slice(9).every((record) => record.transportAttempts === 1 && record.retries === 0), true);
    assert.equal(report.records.slice(9).every((record) => record.validationResult === "pass"), true);
    assert.equal(report.records.slice(9).every((record) => record.parsedResponse?.schema_version === "1.1.0"), true);
    assert.equal(report.records.slice(9).every((record) => record.requestDurationMs !== null), true);
    assert.equal(report.records.slice(9).every((record) => record.estimatedExpenditureUsd === null), true);
    assert.equal(report.records.every((record) => record.overall === "NOT VERIFIED"), true);
    assert.equal(report.records.every((record) => record.syntheticPrompt.length > 0), true);
    assert.equal(sha256(ORIGINAL_JSON), ORIGINAL_JSON_SHA256);
    assert.equal(sha256(ORIGINAL_REVIEW), reviewBefore);
    assert.equal(readFileSync(reportPath, "utf8").includes("GEMINI_API_KEY"), false);
  });
});
