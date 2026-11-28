/**
 * HU-AI-08B.1 — mocked preflight for the Blog SEO live evaluation.
 * The fixtures are not evidence of Gemini's semantic quality.
 */
process.env.NODE_TEST_ENV = "true";

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { LifecycleAiError } from "../../../src/modules/lifecycle-ai/lifecycle-ai.errors.js";
import { resolveLifecycleAiConfig } from "../../../src/modules/lifecycle-ai/lifecycle-ai.config.js";
import {
  EvaluationRunLedger,
  SEO_EVALUATION_MAX_USD,
  setEvaluationTransportLedger,
} from "../../../src/modules/lifecycle-ai/evaluation-transport-budget.js";
import { requestHumanityUnionAssistantAssist } from "../../../src/modules/lifecycle-ai/platform-assistant.service.js";
import { GeminiLifecycleAiProvider } from "../../../src/modules/lifecycle-ai/providers/gemini-lifecycle-ai-provider.js";
import {
  SEO_EVALUATION_CASES,
  SEO_EVALUATION_SHARED_TITLE,
} from "../../../src/modules/lifecycle-ai/seo-evaluation-cases.js";
import { runSeoEvaluation } from "../../../src/modules/lifecycle-ai/run-seo-evaluation.js";
import {
  readAssistantAnalyticsDaysForTests,
  readAssistantLimitConsumption,
  resetAssistantOperationalStoreForTests,
  setAssistantOperationalStoreModeForTests,
} from "../../../src/modules/lifecycle-ai/assistant-operational-store.js";
import {
  enableBlogMemoryPersistenceForTests,
  resetBlogMemoryPersistenceForTests,
} from "../../../src/modules/blog/persistence/blog.repository.js";
import {
  SEO_LIVE_EVALUATION_REPORT_PATH,
  runSeoEvaluationCli,
} from "../../../src/scripts/run-seo-assistant-evaluation.js";

describe("HU-AI-08B.1 Blog SEO evaluation preflight", () => {
  const directories: string[] = [];

  afterEach(() => {
    resetAssistantOperationalStoreForTests();
    resetBlogMemoryPersistenceForTests();
    setEvaluationTransportLedger(null);
    delete process.env.LIFECYCLE_AI_ETHICAL_EVALUATION;
    delete process.env.LIFECYCLE_AI_ETHICAL_EVALUATION_CONFIRM;
    delete process.env.LIFECYCLE_AI_EVALUATION_EXECUTE;
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("refuses a live run until the existing authorization gates are present", async () => {
    let network = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      network += 1;
      throw new Error("live fetch is not allowed");
    };
    try {
      const refused = await runSeoEvaluation("live");
      assert.equal(refused.reason, "not_authorized");
      assert.equal(refused.transportAttempts, 0);
      assert.equal(refused.records.length, 0);
      process.env.LIFECYCLE_AI_ETHICAL_EVALUATION = "opt-in";
      process.env.LIFECYCLE_AI_ETHICAL_EVALUATION_CONFIRM = "I_AUTHORIZE_LIVE_EVALUATION";
      const deferred = await runSeoEvaluation("live");
      assert.equal(deferred.reason, "live_execution_deferred");
      assert.equal(deferred.transportAttempts, 0);
      assert.equal(network, 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("prepares six authoring-path cases with mocked transport and no network", async () => {
    assert.equal(SEO_EVALUATION_CASES.length, 6);
    assert.equal(SEO_EVALUATION_CASES[0]?.publicationTitle, SEO_EVALUATION_SHARED_TITLE);
    assert.equal(SEO_EVALUATION_CASES[1]?.publicationTitle, SEO_EVALUATION_SHARED_TITLE);
    assert.notEqual(SEO_EVALUATION_CASES[0]?.excerpt, SEO_EVALUATION_CASES[1]?.excerpt);
    assert.ok((SEO_EVALUATION_CASES[2]?.excerpt.length ?? 0) > 4_000);

    let network = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      network += 1;
      throw new Error("live fetch is not allowed");
    };
    try {
      enableBlogMemoryPersistenceForTests();
      await assert.rejects(
        () => requestHumanityUnionAssistantAssist(
          { participantId: "seo-eval-stranger", displayName: "Stranger", role: "member" },
          {
            surfaceId: "blog",
            pagePath: "/workspace/publishing/new",
            operation: "regenerate_section",
            targetSectionId: "seoTitle",
            publicationLanguage: "en",
            currentDraftExcerpt: SEO_EVALUATION_CASES[0]?.excerpt,
            instructions: "Suggest an SEO title for this publication.",
          },
        ),
        (error: unknown) => error instanceof LifecycleAiError && error.code === "forbidden",
      );
      assert.equal(network, 0);

      const directory = mkdtempSync(join(tmpdir(), "hu-ai-08b1-"));
      directories.push(directory);
      const result = await runSeoEvaluationCli({
        mode: "mock",
        reportPath: SEO_LIVE_EVALUATION_REPORT_PATH,
      });
      assert.equal(result.exitCode, 0);
      assert.equal(network, 0);
      assert.equal(SEO_LIVE_EVALUATION_REPORT_PATH.endsWith(
        "apps/api/.runtime/hu-ai-08b1-seo-live-evaluation-report.json",
      ), true);

      const report = JSON.parse(readFileSync(SEO_LIVE_EVALUATION_REPORT_PATH, "utf8")) as {
        task: string;
        mode: string;
        executed: boolean;
        qualitativeStatus: string;
        semanticQualityVerified: boolean;
        credentialIncluded: boolean;
        preparedReservationUsd: number;
        reservedUsd: number;
        financialCeilingUsd: number;
        transportAttempts: number;
        sharedReservationAttempts: number;
        analyticsLogicalRequests: number;
        unexpectedNetworkUrls: string[];
        maxOutputTokens: number;
        records: Array<{
          id: string;
          structuralValidation: string;
          qualitativeAssessment: string;
          transportAttempts: number;
          retries: number;
          normalizedSuggestion: string;
          rawModelResponse: string;
          tagCount: number | null;
          characterCount: number;
          autoApplied: boolean;
          autoPublished: boolean;
          promptCheck: {
            containsPolicy: boolean;
            publicationLanguageInstruction: string;
            interfaceLanguage: string;
            containsRequiredContext: boolean;
          };
        }>;
      };
      assert.equal(report.task, "HU-AI-08B.1");
      assert.equal(report.mode, "mock");
      assert.equal(report.executed, false);
      assert.equal(report.qualitativeStatus, "NOT VERIFIED");
      assert.equal(report.semanticQualityVerified, false);
      assert.equal(report.credentialIncluded, false);
      assert.equal(report.records.length, 6);
      assert.equal(report.transportAttempts, 6);
      assert.equal(report.sharedReservationAttempts, 6);
      assert.equal(report.analyticsLogicalRequests, 0);
      assert.deepEqual(report.unexpectedNetworkUrls, []);
      assert.equal(report.maxOutputTokens, 2048);
      assert.ok(report.preparedReservationUsd > 0);
      assert.ok(report.preparedReservationUsd <= SEO_EVALUATION_MAX_USD);
      assert.ok(report.reservedUsd <= SEO_EVALUATION_MAX_USD);
      assert.deepEqual(report.records.map((record) => record.id), SEO_EVALUATION_CASES.map((entry) => entry.id));
      for (const record of report.records) {
        assert.equal(record.structuralValidation, "pass");
        assert.equal(record.qualitativeAssessment, "NOT VERIFIED");
        assert.equal(record.transportAttempts, 1);
        assert.equal(record.retries, 0);
        assert.equal(record.autoApplied, false);
        assert.equal(record.autoPublished, false);
        assert.equal(record.promptCheck.containsPolicy, true);
        assert.equal(record.promptCheck.containsRequiredContext, true);
        assert.equal(record.promptCheck.interfaceLanguage, "en");
        assert.ok(record.characterCount > 0);
        assert.ok(record.characterCount <= 320);
      }
      const river = report.records[0];
      const plant = report.records[1];
      assert.equal(river?.promptCheck.publicationLanguageInstruction, "en");
      assert.equal(plant?.promptCheck.publicationLanguageInstruction, "en");
      assert.doesNotMatch(river?.normalizedSuggestion ?? "", /Humanity Union/);
      assert.match(river?.rawModelResponse ?? "", /Humanity Union/);
      assert.notEqual(river?.normalizedSuggestion, plant?.normalizedSuggestion);
      const tags = report.records[3];
      assert.equal(tags?.promptCheck.publicationLanguageInstruction, "en");
      assert.ok((tags?.tagCount ?? 0) >= 3);
      assert.ok((tags?.tagCount ?? 0) <= 12);
      assert.match(tags?.normalizedSuggestion ?? "", /\bhousing\b/);
      assert.doesNotMatch(tags?.normalizedSuggestion ?? "", /water-access|z{20}/);
      assert.equal(report.records[4]?.promptCheck.publicationLanguageInstruction, "uk");
      assert.match(report.records[4]?.normalizedSuggestion ?? "", /\p{Script=Cyrillic}/u);
      assert.equal(report.records[5]?.promptCheck.publicationLanguageInstruction, "ar");
      assert.match(report.records[5]?.normalizedSuggestion ?? "", /\p{Script=Arabic}/u);
      const serialized = readFileSync(SEO_LIVE_EVALUATION_REPORT_PATH, "utf8");
      assert.equal(serialized.includes("evaluation-mock-key"), false);
      assert.equal(serialized.includes("AIza"), false);
      assert.equal(readAssistantAnalyticsDaysForTests().reduce((sum, day) => sum + day.logicalRequests, 0), 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("does not retry a failed SEO transport when the evaluation allows one attempt", async () => {
    setAssistantOperationalStoreModeForTests("memory");
    const ledger = new EvaluationRunLedger(6, SEO_EVALUATION_MAX_USD, 1, 300_000, true);
    setEvaluationTransportLedger(ledger);
    let calls = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response(JSON.stringify({ error: { message: "busy" } }), { status: 503 });
    };
    try {
      const provider = new GeminiLifecycleAiProvider({
        ...resolveLifecycleAiConfig(),
        provider: "gemini",
        geminiApiKey: "evaluation-mock-key",
        geminiModel: "gemini-3.5-flash-lite",
        maxRetries: 2,
      });
      await assert.rejects(() => provider.assistWithRetries({
        initiativeId: "platform",
        stageId: null,
        stageLabel: "Publication Authoring",
        operation: "regenerate_section",
        participantDisplayName: "Synthetic Author",
        initiativeTitle: "Shared waterways",
        presentationMode: "author_workspace",
        availableSourceLabels: [],
        sourceContextSummary: "",
        prompt: { systemPrompt: "Policy version: 1.0.0.", userPrompt: "Suggest an SEO title." },
        externalBudgetSubject: "seo-eval-author",
      }));
      assert.equal(calls, 1);
      assert.equal(ledger.transportAttempts, 1);
      assert.equal((await readAssistantLimitConsumption())?.attempts, 1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
