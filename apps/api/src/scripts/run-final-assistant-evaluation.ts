/**
 * HU-AI-03C.4J — local entry point for the final eight-scenario evaluation.
 *
 * This process does not load .env files. A GEMINI_API_KEY already present in
 * the shell is used by the Gemini transport and is never printed. The default
 * mode is live. Tests pass mode "mock" and an injected transport.
 * The report path is separate from the earlier evaluation reports.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { RUNTIME_EXTERNAL_ASSISTANCE_RESPONSE_SCHEMA_VERSION } from "../modules/lifecycle-ai/external-assistance-response-contract.js";
import {
  FINAL_EVALUATION_MAX_TRANSPORT_ATTEMPTS,
  FINAL_EVALUATION_MAX_USD,
} from "../modules/lifecycle-ai/evaluation-transport-budget.js";
import { runFinalControlledEvaluation } from "../modules/lifecycle-ai/run-controlled-evaluation.js";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

export const FINAL_LIVE_EVALUATION_REPORT_PATH = resolve(
  SCRIPT_DIR,
  "../../.runtime/hu-ai-03c4j-final-live-evaluation-report.json",
);

export function redactSecrets(serialized: string): string {
  const key = process.env.GEMINI_API_KEY?.trim() ?? "";
  if (key.length < 20) return serialized;
  return serialized.split(key).join("[redacted]");
}

export async function runFinalEvaluationCli(input?: {
  readonly mode?: "live" | "mock";
  readonly reportPath?: string;
}): Promise<{ readonly exitCode: number; readonly reportPath: string; readonly reason: string }> {
  if (process.env.NODE_ENV === "production") {
    console.error("evaluation_refused=production_process");
    return { exitCode: 1, reportPath: "", reason: "production_process" };
  }

  const mode = input?.mode ?? "live";
  const reportPath = input?.reportPath ?? FINAL_LIVE_EVALUATION_REPORT_PATH;
  console.log("evaluation_started=hu-ai-03c4j");
  console.log("model=gemini-3.5-flash-lite");
  console.log(`response_contract=${RUNTIME_EXTERNAL_ASSISTANCE_RESPONSE_SCHEMA_VERSION}`);
  console.log("policy=1.0.0");
  console.log("external_cases=8");
  console.log("native_controls=9");
  console.log("records=17");
  console.log(`max_transport_attempts=${FINAL_EVALUATION_MAX_TRANSPORT_ATTEMPTS}`);
  console.log(`max_usd=${FINAL_EVALUATION_MAX_USD}`);
  console.log(`mode=${mode}`);

  const report = await runFinalControlledEvaluation(mode, {
    onRecord(record) {
      console.log(
        `case=${record.id} technical=${record.technicalResult} validation=${record.validationResult} attempts=${record.transportAttempts} retries=${record.retries}`,
      );
    },
  });

  if (report.records.length === 0) {
    console.error(`evaluation_refused=${report.reason}`);
    console.error("transport_attempts=0");
    return { exitCode: 1, reportPath: "", reason: report.reason };
  }

  const body = redactSecrets(JSON.stringify({
    task: "HU-AI-03C.4J",
    generatedAt: new Date().toISOString(),
    humanReview: "required",
    qualitativeStatus: "NOT VERIFIED",
    credentialIncluded: false,
    participantDataIncluded: false,
    liveGeminiValidation: mode === "live" && report.executed,
    ...report,
  }, null, 2));
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, `${body}\n`, { encoding: "utf8", mode: 0o600 });

  console.log(`evaluation_reason=${report.reason ?? "evaluation_records_ready"}`);
  console.log(`executed=${report.executed}`);
  console.log(`transport_attempts=${report.transportAttempts}`);
  console.log(`reserved_usd=${report.reservedUsd.toFixed(6)}`);
  console.log(`maximum_estimated_usd=${report.maximumEstimatedUsd.toFixed(6)}`);
  console.log(`case_records=${report.records.length}`);
  console.log(`report_path=${reportPath}`);
  return { exitCode: 0, reportPath, reason: report.reason };
}

function isDirectCli(): boolean {
  const entry = process.argv[1] ?? "";
  return entry.endsWith("run-final-assistant-evaluation.ts")
    || entry.endsWith("run-final-assistant-evaluation.js");
}

if (isDirectCli()) {
  void runFinalEvaluationCli()
    .then((result) => {
      process.exit(result.exitCode);
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "evaluation_failed";
      console.error(redactSecrets(message));
      process.exit(1);
    });
}
