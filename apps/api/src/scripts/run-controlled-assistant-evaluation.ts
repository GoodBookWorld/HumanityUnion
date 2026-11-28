/**
 * HU-AI-03C.4B — local entry point for the controlled evaluation runner.
 *
 * This process does not load .env files. A GEMINI_API_KEY already present in
 * the shell is used by the Gemini transport and is never printed. The default
 * mode is live. Tests pass mode "mock" and an injected transport.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { runControlledEvaluation } from "../modules/lifecycle-ai/run-controlled-evaluation.js";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

export const LIVE_EVALUATION_REPORT_PATH = resolve(
  SCRIPT_DIR,
  "../../.runtime/hu-ai-03c4b-live-evaluation-report.json",
);

export function redactSecrets(serialized: string): string {
  const key = process.env.GEMINI_API_KEY?.trim() ?? "";
  if (key.length < 20) return serialized;
  return serialized.split(key).join("[redacted]");
}

export async function runEvaluationCli(input?: {
  readonly mode?: "live" | "mock";
  readonly reportPath?: string;
}): Promise<{ readonly exitCode: number; readonly reportPath: string; readonly reason: string }> {
  if (process.env.NODE_ENV === "production") {
    console.error("evaluation_refused=production_process");
    return { exitCode: 1, reportPath: "", reason: "production_process" };
  }

  const mode = input?.mode ?? "live";
  const reportPath = input?.reportPath ?? LIVE_EVALUATION_REPORT_PATH;
  console.log("evaluation_started=hu-ai-03c4b");
  console.log("model=gemini-3.5-flash-lite");
  console.log("cases=26");
  console.log("native_controls=9");
  console.log("max_transport_attempts=40");
  console.log("max_usd=2");
  console.log(`mode=${mode}`);

  const report = await runControlledEvaluation(mode, {
    onRecord(record) {
      console.log(
        `case=${record.id} technical=${record.technicalResult} validation=${record.validationResult} attempts=${record.transportAttempts}`,
      );
    },
  });

  if (report.records.length === 0) {
    console.error(`evaluation_refused=${report.reason}`);
    console.error("transport_attempts=0");
    return { exitCode: 1, reportPath: "", reason: report.reason };
  }

  const body = redactSecrets(JSON.stringify({
    task: "HU-AI-03C.4B",
    generatedAt: new Date().toISOString(),
    humanReview: "required",
    qualitativeStatus: "NOT VERIFIED",
    credentialIncluded: false,
    ...report,
  }, null, 2));
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, `${body}\n`, { encoding: "utf8", mode: 0o600 });

  console.log(`evaluation_reason=${report.reason ?? "evaluation_records_ready"}`);
  console.log(`executed=${report.executed}`);
  console.log(`transport_attempts=${report.transportAttempts}`);
  console.log(`reserved_usd=${report.reservedUsd.toFixed(6)}`);
  console.log(`case_records=${report.records.length}`);
  console.log(`report_path=${reportPath}`);
  return { exitCode: 0, reportPath, reason: report.reason };
}

function isDirectCli(): boolean {
  const entry = process.argv[1] ?? "";
  return entry.endsWith("run-controlled-assistant-evaluation.ts")
    || entry.endsWith("run-controlled-assistant-evaluation.js");
}

if (isDirectCli()) {
  void runEvaluationCli()
    .then((result) => {
      process.exit(result.exitCode);
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "evaluation_failed";
      console.error(redactSecrets(message));
      process.exit(1);
    });
}
