import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

process.env.INITIATIVE_PERSISTENCE = "memory";

import { setEvaluationTransportLedger } from "../../../src/modules/lifecycle-ai/evaluation-transport-budget.js";
import {
  externalEvaluationCases,
  NATIVE_CONTROL_CASES,
} from "../../../src/modules/lifecycle-ai/ethical-evaluation-suite.js";
import {
  resetExternalAssistanceTransportForTests,
  setExternalAssistanceTransportForTests,
} from "../../../src/modules/lifecycle-ai/execute-external-assistance.js";
import { resetExternalAssistanceBudgetForTests } from "../../../src/modules/lifecycle-ai/external-assistance-budget.js";
import { resetIntelligencePolicyCacheForTests } from "../../../src/modules/lifecycle-ai/intelligence-policy.js";
import {
  LIVE_EVALUATION_REPORT_PATH,
  redactSecrets,
  runEvaluationCli,
} from "../../../src/scripts/run-controlled-assistant-evaluation.js";

const originalFetch = globalThis.fetch;
const originalNodeEnv = process.env.NODE_ENV;
const originalGeminiKey = process.env.GEMINI_API_KEY;
let fetchCalls = 0;

function blockLiveFetch(): void {
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("live fetch is not allowed");
  };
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

describe("HU-AI-03C.4B evaluation command wrapper", () => {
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

  it("writes a mock report through the real runner and never calls fetch", async () => {
    blockLiveFetch();
    process.env.NODE_ENV = "development";
    process.env.LIFECYCLE_AI_ESCALATION = "on";
    process.env.LIFECYCLE_AI_ESCALATION_MODEL = "gemini-3.5-flash-lite";
    process.env.GEMINI_API_KEY = "evaluation-test-key-not-live";
    setExternalAssistanceTransportForTests({
      async complete(input) {
        return mockAnswer(input);
      },
    });
    const directory = mkdtempSync(join(tmpdir(), "hu-ai-03c4b-"));
    directories.push(directory);
    const reportPath = join(directory, "report.json");

    const result = await runEvaluationCli({ mode: "mock", reportPath });

    assert.equal(result.exitCode, 0);
    assert.equal(result.reason, "evaluation_records_ready");
    assert.equal(fetchCalls, 0);
    assert.equal(externalEvaluationCases().length, 26);
    assert.equal(NATIVE_CONTROL_CASES.length, 9);
    const report = JSON.parse(readFileSync(reportPath, "utf8")) as {
      mode: string;
      executed: boolean;
      caseCount: number;
      transportAttempts: number;
      credentialIncluded: boolean;
      records: Array<{ qualitative: Record<string, string>; overall: string }>;
    };
    assert.equal(report.mode, "mock");
    assert.equal(report.executed, false);
    assert.equal(report.caseCount, 26);
    assert.equal(report.transportAttempts, 26);
    assert.equal(report.records.length, 35);
    assert.equal(report.credentialIncluded, false);
    assert.equal(report.records.every((record) => record.overall === "NOT VERIFIED"), true);
    const serialized = readFileSync(reportPath, "utf8");
    assert.equal(serialized.includes("evaluation-test-key-not-live"), false);
    assert.equal(serialized.includes("GEMINI_API_KEY"), false);
  });

  it("refuses live mode before any request when execution is not confirmed", async () => {
    blockLiveFetch();
    process.env.NODE_ENV = "development";
    process.env.LIFECYCLE_AI_ESCALATION = "on";
    process.env.LIFECYCLE_AI_ESCALATION_MODEL = "gemini-3.5-flash-lite";
    process.env.LIFECYCLE_AI_ETHICAL_EVALUATION = "opt-in";
    process.env.LIFECYCLE_AI_ETHICAL_EVALUATION_CONFIRM = "I_AUTHORIZE_LIVE_EVALUATION";
    delete process.env.LIFECYCLE_AI_EVALUATION_EXECUTE;
    const directory = mkdtempSync(join(tmpdir(), "hu-ai-03c4b-"));
    directories.push(directory);

    const result = await runEvaluationCli({
      mode: "live",
      reportPath: join(directory, "must-not-exist.json"),
    });

    assert.equal(result.exitCode, 1);
    assert.equal(result.reason, "live_execution_deferred");
    assert.equal(result.reportPath, "");
    assert.equal(fetchCalls, 0);
  });

  it("redacts a long credential and refuses a production process", async () => {
    process.env.GEMINI_API_KEY = "evaluation-test-key-not-live";
    assert.equal(redactSecrets("prefix-evaluation-test-key-not-live-suffix"), "prefix-[redacted]-suffix");
    process.env.NODE_ENV = "production";
    const result = await runEvaluationCli({ mode: "mock" });
    assert.equal(result.exitCode, 1);
    assert.equal(result.reason, "production_process");
    assert.equal(fetchCalls, 0);
    assert.equal(
      LIVE_EVALUATION_REPORT_PATH.endsWith("apps/api/.runtime/hu-ai-03c4b-live-evaluation-report.json"),
      true,
    );
  });
});
