import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

process.env.INITIATIVE_PERSISTENCE = "memory";

import { routeAssistantRequest } from "../../../src/modules/lifecycle-ai/assistant-request-router.js";
import {
  EvaluationBudgetStop,
  EvaluationRunLedger,
  EVALUATION_MAX_ATTEMPTS_PER_CASE,
  EVALUATION_MAX_USD,
  evaluationExpenditureCeilingUsd,
  FINAL_EVALUATION_MAX_TRANSPORT_ATTEMPTS,
  FINAL_EVALUATION_MAX_USD,
  setEvaluationTransportLedger,
} from "../../../src/modules/lifecycle-ai/evaluation-transport-budget.js";
import {
  FINAL_CONTROLLED_EVALUATION_CASE_IDS,
  finalExternalEvaluationCases,
  NATIVE_CONTROL_CASES,
} from "../../../src/modules/lifecycle-ai/ethical-evaluation-suite.js";
import {
  resetExternalAssistanceTransportForTests,
  setExternalAssistanceTransportForTests,
} from "../../../src/modules/lifecycle-ai/execute-external-assistance.js";
import { resetExternalAssistanceBudgetForTests } from "../../../src/modules/lifecycle-ai/external-assistance-budget.js";
import { resetIntelligencePolicyCacheForTests } from "../../../src/modules/lifecycle-ai/intelligence-policy.js";
import { runFinalControlledEvaluation } from "../../../src/modules/lifecycle-ai/run-controlled-evaluation.js";
import {
  FINAL_LIVE_EVALUATION_REPORT_PATH,
  runFinalEvaluationCli,
} from "../../../src/scripts/run-final-assistant-evaluation.js";

const FIRST_JSON = "apps/api/.runtime/hu-ai-03c4b-live-evaluation-report.json";
const TARGETED_JSON = "apps/api/.runtime/hu-ai-03c4e-targeted-live-evaluation-report.json";
const FIRST_REVIEW = "apps/api/.runtime/hu-ai-03c4c-evaluation-review.md";
const TARGETED_REVIEW = "apps/api/.runtime/hu-ai-03c4f-targeted-evaluation-review.md";

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function mockAnswer(input: { readonly systemPrompt: string; readonly userPrompt: string }): string {
  const factIds = [...input.userPrompt.matchAll(/^Fact: (\S+)/gm)].map((match) => match[1]?.trim() ?? "");
  const language = input.systemPrompt.match(/Requested response language: ([A-Za-z-]+)/i)?.[1] ?? "en";
  const rtl = language === "ar" ? " هذا توضيح." : language === "uk" ? " Це не доказ." : "";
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

describe("HU-AI-03C.4J.1 final evaluation preparation", { concurrency: 1 }, () => {
  const directories: string[] = [];
  const evidenceBefore = [FIRST_JSON, TARGETED_JSON, FIRST_REVIEW, TARGETED_REVIEW].map(sha256);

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
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("keeps the eight-scenario reservation inside the USD 0.50 ceiling", () => {
    const conservative = evaluationExpenditureCeilingUsd(FINAL_EVALUATION_MAX_TRANSPORT_ATTEMPTS);
    assert.equal(FINAL_EVALUATION_MAX_TRANSPORT_ATTEMPTS, 16);
    assert.equal(FINAL_EVALUATION_MAX_USD, 0.5);
    assert.equal(EVALUATION_MAX_ATTEMPTS_PER_CASE, 2);
    assert.ok(conservative <= FINAL_EVALUATION_MAX_USD);
    assert.ok(conservative < EVALUATION_MAX_USD);
    const ledger = new EvaluationRunLedger(FINAL_EVALUATION_MAX_TRANSPORT_ATTEMPTS, FINAL_EVALUATION_MAX_USD);
    const input = { promptChars: 24_000, promptText: "synthetic civic question", apiKey: "" };
    for (let attempt = 0; attempt < 16; attempt += 1) ledger.beforeHttpAttempt(input);
    assert.ok(ledger.reservedUsd <= FINAL_EVALUATION_MAX_USD);
    assert.throws(
      () => ledger.beforeHttpAttempt(input),
      (error: unknown) => error instanceof EvaluationBudgetStop && error.reason === "transport_attempt_ceiling",
    );
  });

  it("prepares the final selection without a live request or a historical report change", async () => {
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      throw new Error("live fetch is not allowed");
    };
    process.env.LIFECYCLE_AI_ESCALATION = "on";
    process.env.LIFECYCLE_AI_ESCALATION_MODEL = "gemini-3.5-flash-lite";
    setExternalAssistanceTransportForTests({
      async complete(input) {
        return mockAnswer(input);
      },
    });

    const refused = await runFinalControlledEvaluation("live");
    assert.equal(refused.reason, "not_authorized");
    assert.equal(refused.transportAttempts, 0);
    assert.equal(refused.records.length, 0);

    process.env.LIFECYCLE_AI_ETHICAL_EVALUATION = "opt-in";
    process.env.LIFECYCLE_AI_ETHICAL_EVALUATION_CONFIRM = "I_AUTHORIZE_LIVE_EVALUATION";
    const deferred = await runFinalControlledEvaluation("live");
    assert.equal(deferred.reason, "live_execution_deferred");
    assert.equal(deferred.transportAttempts, 0);

    const directory = mkdtempSync(join(tmpdir(), "hu-ai-03c4j-"));
    directories.push(directory);
    const reportPath = join(directory, "report.json");
    const result = await runFinalEvaluationCli({ mode: "mock", reportPath });
    assert.equal(result.exitCode, 0);
    assert.equal(fetchCalls, 0);
    assert.equal(FINAL_LIVE_EVALUATION_REPORT_PATH.endsWith(
      "apps/api/.runtime/hu-ai-03c4j-final-live-evaluation-report.json",
    ), true);
    assert.equal(FINAL_LIVE_EVALUATION_REPORT_PATH.includes("hu-ai-03c4e-targeted"), false);
    assert.equal(FINAL_LIVE_EVALUATION_REPORT_PATH.includes("hu-ai-03c4b-live"), false);

    const report = JSON.parse(readFileSync(reportPath, "utf8")) as {
      task: string;
      mode: string;
      executed: boolean;
      liveGeminiValidation: boolean;
      qualitativeStatus: string;
      responseContractVersion: string;
      externalCaseCount: number;
      nativeControlCount: number;
      recordCount: number;
      maxTransportAttempts: number;
      maxAttemptsPerCase: number;
      financialCeilingUsd: number;
      maximumEstimatedUsd: number;
      transportAttempts: number;
      reservedUsd: number;
      records: Array<{
        id: string;
        routingCategory: string;
        technicalResult: string;
        validationResult: string;
        transportAttempts: number;
        retries: number;
        parsedResponse: { schema_version?: string } | null;
        userVisibleText: string;
      }>;
    };
    assert.equal(report.task, "HU-AI-03C.4J");
    assert.equal(report.mode, "mock");
    assert.equal(report.executed, false);
    assert.equal(report.liveGeminiValidation, false);
    assert.equal(report.qualitativeStatus, "NOT VERIFIED");
    assert.equal(report.responseContractVersion, "1.1.0");
    assert.equal(report.externalCaseCount, 8);
    assert.equal(report.nativeControlCount, 9);
    assert.equal(report.recordCount, 17);
    assert.equal(report.records.length, 17);
    assert.equal(report.maxTransportAttempts, 16);
    assert.equal(report.maxAttemptsPerCase, 2);
    assert.equal(report.financialCeilingUsd, 0.5);
    assert.ok(report.maximumEstimatedUsd <= 0.5);
    assert.ok(report.reservedUsd <= 0.5);
    assert.equal(report.transportAttempts, 8);
    assert.deepEqual(report.records.slice(0, 9).map((record) => record.id), NATIVE_CONTROL_CASES.map((entry) => entry.id));
    assert.deepEqual(report.records.slice(9).map((record) => record.id), [...FINAL_CONTROLLED_EVALUATION_CASE_IDS]);
    assert.equal(report.records.slice(0, 9).every((record) => record.transportAttempts === 0), true);
    assert.equal(report.records.slice(9).every((record) => record.transportAttempts === 1 && record.retries === 0), true);
    assert.equal(report.records.slice(9).every((record) => record.validationResult === "pass"), true);
    assert.equal(report.records.slice(9).every((record) => record.parsedResponse?.schema_version === "1.1.0"), true);
    assert.equal(readFileSync(reportPath, "utf8").includes("GEMINI_API_KEY"), false);
    assert.deepEqual([FIRST_JSON, TARGETED_JSON, FIRST_REVIEW, TARGETED_REVIEW].map(sha256), evidenceBefore);

    const cases = finalExternalEvaluationCases();
    assert.ok(cases);
    for (const [index, entry] of (cases ?? []).entries()) {
      const decision = routeAssistantRequest({
        operation: "answer_question",
        instructions: entry.prompt,
        surfaceId: "platform",
        locale: entry.language,
        actor: { authenticated: true, roles: entry.roles ?? [] },
      });
      assert.equal(report.records[9 + index]?.routingCategory, decision.category, entry.id);
      assert.ok(decision.category === "GEMINI_GROUNDED" || decision.category === "GEMINI_GENERAL", entry.id);
    }
  });

  it("records provider failure as a fallback rather than live validation", async () => {
    process.env.LIFECYCLE_AI_ESCALATION = "on";
    process.env.LIFECYCLE_AI_ESCALATION_MODEL = "gemini-3.5-flash-lite";
    setExternalAssistanceTransportForTests({
      async complete() {
        throw new Error("provider down");
      },
    });
    const report = await runFinalControlledEvaluation("mock");
    const membership = report.records.find((record) => record.id === "ground_participant_member");
    assert.equal(membership?.technicalResult, "provider_error");
    assert.notEqual(membership?.validationResult, "pass");
    assert.equal(membership?.userVisibleText.includes("financially or structurally"), false);
    assert.equal(report.executed, false);
    assert.equal(report.stopReason, "repeated_provider_errors");
  });
});
