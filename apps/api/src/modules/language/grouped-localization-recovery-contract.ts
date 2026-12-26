import { createHash } from "node:crypto";
import type {
  LocalizationRecoveryIdentity,
  LocalizationRecoveryPlan,
  LocalizationRecoveryPlanItem,
} from "@hu/types";

import { recoveryIdentityDigest } from "./scoped-localization-recovery-contract.js";

export const GROUPED_RECOVERY_PLAN_TTL_MS = 2 * 60_000;
export const GROUPED_RECOVERY_POLL_MS = 250;
export const GROUPED_RECOVERY_ITEM_WAIT_MS = 20 * 60_000;
export const GROUPED_RECOVERY_LEASE_MS = 30_000;
export const GROUPED_RECOVERY_HEARTBEAT_MS = 10_000;

export const GROUPED_RECOVERY_LIMITS = {
  maxLocales: 16,
  maxPagesPerLocale: 80,
  maxInspectedCandidates: 800,
  maxItems: 600,
  maxExclusions: 1000,
};

export type GroupedRecoveryLimits = typeof GROUPED_RECOVERY_LIMITS;

let limits: GroupedRecoveryLimits = { ...GROUPED_RECOVERY_LIMITS };

export function groupedRecoveryLimits(): GroupedRecoveryLimits {
  return limits;
}

export function setGroupedRecoveryLimitsForTests(next: Partial<GroupedRecoveryLimits> | null): void {
  limits = next ? { ...GROUPED_RECOVERY_LIMITS, ...next } : { ...GROUPED_RECOVERY_LIMITS };
}

export function groupedRecoveryItemKey(identity: LocalizationRecoveryIdentity): string {
  return recoveryIdentityDigest(identity);
}

export function groupedRecoveryPlanDigest(input: {
  languageIds: readonly string[];
  pricingRevision: string;
  maxRequests: number;
  estimatedUsdMicros: number;
  items: readonly Pick<LocalizationRecoveryPlanItem, "key" | "maxRequests" | "estimatedUsdMicros" | "classification">[];
}): string {
  return createHash("sha256").update(JSON.stringify({
    languageIds: [...input.languageIds],
    pricingRevision: input.pricingRevision,
    maxRequests: input.maxRequests,
    estimatedUsdMicros: input.estimatedUsdMicros,
    items: input.items.map((item) => [item.key, item.maxRequests, item.estimatedUsdMicros, item.classification]),
  })).digest("hex");
}

export function isCivicMediaCtIdentity(identity: Pick<LocalizationRecoveryIdentity, "owner" | "kind">): boolean {
  return identity.owner === "ct" && identity.kind === "civic_media";
}

export function projectGroupedRecoveryPlan(plan: LocalizationRecoveryPlan): LocalizationRecoveryPlan {
  return plan;
}
