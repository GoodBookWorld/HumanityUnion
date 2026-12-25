/**
 * AUTO-07B.2 — Gemini pricing deadline detector.
 * Uses the existing UTC verifyBy semantics: expired when now >= Date.parse(verifyBy).
 */
import type { LocalizationGeminiPricingSettings } from "@hu/types";

import type { AdminConditionDetection, DetectedAdminCondition } from "./admin-condition.types.js";

export const ADMIN_PRICING_CONDITION_KEY = "loc:pricing" as const;
export const ADMIN_PRICING_HREF = "/admin/languages#gemini-pricing";
export const ADMIN_PRICING_WARNING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

function pricingCondition(
  severity: DetectedAdminCondition["severity"],
  title: string,
  targetLabel: string,
): DetectedAdminCondition {
  return {
    dedupeKey: ADMIN_PRICING_CONDITION_KEY,
    severity,
    title,
    targetLabel,
    targetHref: ADMIN_PRICING_HREF,
  };
}

export function detectAdminPricingCondition(
  settings: LocalizationGeminiPricingSettings,
  nowMs: number,
): AdminConditionDetection {
  if (settings.status === "missing") {
    return {
      evidence: "confirmed",
      conditions: [
        pricingCondition(
          "critical",
          "Gemini pricing is missing",
          "Save a verified Gemini pricing policy before preparation or recovery.",
        ),
      ],
    };
  }

  if (settings.status === "invalid") {
    return {
      evidence: "confirmed",
      conditions: [
        pricingCondition(
          "critical",
          "Gemini pricing is invalid",
          "Replace the stored pricing policy with a verified configuration.",
        ),
      ],
    };
  }

  const verifyBy = settings.policy.verifyBy;
  const verifyByMs = Date.parse(verifyBy);
  if (!Number.isFinite(verifyByMs)) {
    return {
      evidence: "confirmed",
      conditions: [
        pricingCondition(
          "critical",
          "Gemini pricing is invalid",
          "Replace the stored pricing policy with a verified configuration.",
        ),
      ],
    };
  }

  if (settings.status === "expired" || nowMs >= verifyByMs) {
    return {
      evidence: "confirmed",
      conditions: [
        pricingCondition(
          "critical",
          "Gemini pricing verification expired",
          `Verification ended at ${verifyBy} 00:00 UTC.`,
        ),
      ],
    };
  }

  if (nowMs >= verifyByMs - ADMIN_PRICING_WARNING_WINDOW_MS) {
    return {
      evidence: "confirmed",
      conditions: [
        pricingCondition(
          "warning",
          "Gemini pricing verification expires soon",
          `Verify pricing again before ${verifyBy} 00:00 UTC.`,
        ),
      ],
    };
  }

  return { evidence: "confirmed", conditions: [] };
}
