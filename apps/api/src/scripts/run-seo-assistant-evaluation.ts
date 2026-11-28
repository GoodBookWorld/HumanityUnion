/**
 * HU-AI-08B.1 — local entry point for the Blog SEO evaluation.
 *
 * This process does not load .env files. A GEMINI_API_KEY already present in
 * the shell is used only by a later authorized live run and is never printed.
 * The default mode is live. Tests pass mode "mock".
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  EVALUATION_MAX_OUTPUT_TOKENS,
  SEO_EVALUATION_MAX_TRANSPORT_ATTEMPTS,
  SEO_EVALUATION_MAX_USD,
} from "../modules/lifecycle-ai/evaluation-transport-budget.js";
import { INTELLIGENCE_POLICY_VERSION } from "../modules/lifecycle-ai/intelligence-policy.js";
import { runSeoEvaluation } from "../modules/lifecycle-ai/run-seo-evaluation.js";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

export const SEO_LIVE_EVALUATION_REPORT_PATH = resolve(
  SCRIPT_DIR,
  "../../.runtime/hu-ai-08b1-seo-live-evaluation-report.json",
);

export function redactSecrets(serialized: string): string {
  const key = process.env.GEMINI_API_KEY?.trim() ?? "";
  if (key.length < 20) return serialized;
  return serialized.split(key).join("[redacted]");
}

export async function runSeoEvaluationCli(input?: {
  readonly mode?: "live" | "mock";
  readonly reportPath?: string;
}): Promise<{ readonly exitCode: number; readonly reportPath: string; readonly reason: string }> {
  if (process.env.NODE_ENV === "production") {
    console.error("evaluation_refused=production_process");
    return { exitCode: 1, reportPath: "", reason: "production_process" };
  }

  const mode = input?.mode ?? "live";
  const reportPath = input?.reportPath ?? SEO_LIVE_EVALUATION_REPORT_PATH;
  console.log("evaluation_started=hu-ai-08b1");
  console.log("model=gemini-3.5-flash-lite");
  console.log(`policy=${INTELLIGENCE_POLICY_VERSION}`);
  console.log("cases=6");
  console.log(`max_transport_attempts=${SEO_EVALUATION_MAX_TRANSPORT_ATTEMPTS}`);
  console.log("max_attempts_per_case=1");
  console.log(`max_output_tokens=${EVALUATION_MAX_OUTPUT_TOKENS}`);
  console.log(`max_usd=${SEO_EVALUATION_MAX_USD}`);
  console.log(`mode=${mode}`);

  const report = await runSeoEvaluation(mode);
  if (report.records.length === 0) {
    console.error(`evaluation_refused=${report.reason}`);
    console.error("transport_attempts=0");
    return { exitCode: 1, reportPath: "", reason: report.reason };
  }

  const body = redactSecrets(JSON.stringify({
    task: "HU-AI-08B.1",
    generatedAt: new Date().toISOString(),
    humanReview: "required",
    qualitativeStatus: "NOT VERIFIED",
    credentialIncluded: false,
    participantDataIncluded: false,
    liveGeminiValidation: mode === "live" && report.executed,
    mockedResponsesAreFixtures: mode === "mock",
    semanticQualityVerified: false,
    ...report,
  }, null, 2));
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, `${body}\n`, { encoding: "utf8", mode: 0o600 });

  console.log(`evaluation_reason=${report.reason}`);
  console.log(`executed=${report.executed}`);
  console.log(`transport_attempts=${report.transportAttempts}`);
  console.log(`prepared_reservation_usd=${report.preparedReservationUsd.toFixed(6)}`);
  console.log(`reserved_usd=${report.reservedUsd.toFixed(6)}`);
  console.log(`case_records=${report.records.length}`);
  console.log(`report_path=${reportPath}`);
  return { exitCode: report.records.every((record) => record.structuralValidation === "pass") ? 0 : 1, reportPath, reason: report.reason };
}

function isDirectCli(): boolean {
  const entry = process.argv[1] ?? "";
  return entry.endsWith("run-seo-assistant-evaluation.ts")
    || entry.endsWith("run-seo-assistant-evaluation.js");
}

if (isDirectCli()) {
  void runSeoEvaluationCli()
    .then((result) => {
      process.exit(result.exitCode);
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "evaluation_failed";
      console.error(redactSecrets(message));
      process.exit(1);
    });
}
