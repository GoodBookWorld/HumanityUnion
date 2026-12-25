import { createHash } from "node:crypto";
import type { LocalizationRecoveryIdentity } from "@hu/types";
import { AdministrationValidationError } from "../administration/administration.errors.js";

export type ScopedCtRecoveryClassification =
  | "create_missing"
  | "refresh_stale"
  | "repair_invalid"
  | "no_action"
  | "unsupported";

export type ScopedRecoveryInspection = {
  state: "gap" | "excluded";
  reason: string;
  operations: readonly string[];
  maxRequests: number;
  estimatedInputTokens: number;
  maxOutputTokens: number;
  terminologyBasis?: string;
  classification?: ScopedCtRecoveryClassification;
};

export const RECOVERY_APPROVAL_TTL_MS = 2 * 60_000;
export const RECOVERY_EXECUTION_TTL_MS = 15 * 60_000;
/** PLP scoped recovery remains a single bounded request. */
export const RECOVERY_MAX_REQUESTS = 1;
/** Existing CT chunk planner already bounds one warm attempt to this many requests. */
export const RECOVERY_CT_MAX_REQUESTS = 24;
export const RECOVERY_MAX_REQUEST_BYTES = 48_000;
export const RECOVERY_MAX_OUTPUT_TOKENS = 16_384;
/** Per-request estimated allowance. Multi-request plans do not raise this ceiling. */
export const RECOVERY_MAX_ESTIMATED_MICROS = 150_000;

export function parseLocalizationRecoveryIdentity(input: unknown, locale: string): LocalizationRecoveryIdentity {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new AdministrationValidationError("Select one measured recovery identity.");
  }
  const { owner, kind, sourceId, version, schemaVersion } = input as Record<string, unknown>;
  const safe = (value: unknown, max: number): value is string =>
    typeof value === "string" && value.length > 0 && value.length <= max &&
    value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
  if ((owner !== "ct" && owner !== "plp") || (input as { locale?: unknown }).locale !== locale ||
      typeof kind !== "string" || !/^[a-z][a-z0-9_]{0,80}$/.test(kind) ||
      !safe(sourceId, 240) || !safe(version, 160) ||
      (owner === "plp" ? !safe(schemaVersion, 160) : schemaVersion !== undefined)) {
    throw new AdministrationValidationError("A current version and exact locale are required.");
  }
  return { owner, locale, kind, sourceId, version, ...(owner === "plp" && { schemaVersion: schemaVersion as string }) };
}

export function recoveryIdentityDigest(input: LocalizationRecoveryIdentity, includeVersion = true): string {
  return createHash("sha256").update(JSON.stringify([
    input.owner, input.kind, input.sourceId, input.locale,
    ...(includeVersion ? [input.version, input.schemaVersion ?? null] : []),
  ])).digest("hex");
}

export function recoveryBasis(inspection: ScopedRecoveryInspection): string {
  return createHash("sha256").update(JSON.stringify([
    inspection.state, inspection.reason, inspection.operations, inspection.maxRequests,
    inspection.estimatedInputTokens, inspection.maxOutputTokens,
    inspection.terminologyBasis ?? null, inspection.classification ?? null,
  ])).digest("hex");
}

export function recoveryTerminologyBasis(value: string | undefined): string {
  return createHash("sha256").update(value?.trim() ?? "").digest("hex");
}

export function isScopedLocalizationRecoveryEnabled(): boolean {
  return process.env.HU_SCOPED_LOCALIZATION_RECOVERY === "enabled";
}

export function recoveryUsdMicros(input: {
  inputTokens: number;
  generatedTokens: number;
  inputMicrosPerMillion: number;
  generatedMicrosPerMillion: number;
}): number {
  const amount = (BigInt(input.inputTokens) * BigInt(input.inputMicrosPerMillion) +
    BigInt(input.generatedTokens) * BigInt(input.generatedMicrosPerMillion) + 999_999n) / 1_000_000n;
  return Number(amount <= BigInt(Number.MAX_SAFE_INTEGER) ? amount : BigInt(Number.MAX_SAFE_INTEGER));
}
