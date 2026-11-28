/**
 * HU-AI-03C.3 — in-memory limits for supplementary external assistance.
 *
 * These limits are separate from the existing Assistant request limits and from
 * Google API quota. Quota availability is not an approved financial budget.
 * Raw questions and response text are not stored.
 */

import { createHash } from "node:crypto";

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function resolveExternalAssistanceBudget(): {
  readonly maxPerParticipantPerDay: number;
  readonly maxPerDay: number;
} {
  return {
    maxPerParticipantPerDay: parsePositiveInt(
      process.env.LIFECYCLE_AI_ESCALATION_MAX_PER_PARTICIPANT_PER_DAY,
      20,
    ),
    maxPerDay: parsePositiveInt(process.env.LIFECYCLE_AI_ESCALATION_MAX_PER_DAY, 100),
  };
}

const participantDays = new Map<string, { day: string; count: number }>();
let globalDay = "";
let globalCount = 0;

function dayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function participantBucket(participantKey: string): string {
  return createHash("sha256").update(participantKey).digest("hex").slice(0, 16);
}

export function resetExternalAssistanceBudgetForTests(): void {
  participantDays.clear();
  globalDay = "";
  globalCount = 0;
}

export function assertExternalAssistanceBudget(participantKey: string): boolean {
  const budget = resolveExternalAssistanceBudget();
  const today = dayKey();
  if (globalDay !== today) {
    globalDay = today;
    globalCount = 0;
  }
  if (globalCount >= budget.maxPerDay) return false;
  const bucket = participantBucket(participantKey);
  const current = participantDays.get(bucket);
  const count = current?.day === today ? current.count : 0;
  if (count >= budget.maxPerParticipantPerDay) return false;
  participantDays.set(bucket, { day: today, count: count + 1 });
  globalCount += 1;
  return true;
}
