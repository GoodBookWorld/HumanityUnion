/**
 * AUTO-07B.4B — WEB memory pressure detector.
 * Critical when RSS is at least 90% of an explicit configured limit.
 */
import type { AdminWebMemorySnapshotResult } from "../../system-health/web-system-health.service.js";
import type { AdminConditionDetection } from "./admin-condition.types.js";

export const ADMIN_WEB_MEMORY_CONDITION_KEY = "web:memory" as const;
export const ADMIN_WEB_MEMORY_HREF = "/admin/diagnostics#web-memory-critical-loads";

export function resolveAuthoritativeWebMemoryPressure(
  rss: number,
  limitBytes: number | null,
): "unknown" | "below" | "critical" {
  if (limitBytes === null || !Number.isSafeInteger(rss) || rss < 0) {
    return "unknown";
  }
  if (rss * 10 >= limitBytes * 9) {
    return "critical";
  }
  return "below";
}

export function detectAdminWebMemoryCondition(
  result: AdminWebMemorySnapshotResult | null,
): AdminConditionDetection {
  if (!result || !result.available || !result.snapshot) {
    return { evidence: "unavailable", conditions: [] };
  }
  const { rss, limitBytes, pressure } = result.snapshot;
  const authoritative = resolveAuthoritativeWebMemoryPressure(rss, limitBytes);
  if (authoritative === "unknown" || pressure === "unknown" || pressure !== authoritative) {
    return { evidence: "unavailable", conditions: [] };
  }
  if (authoritative === "critical") {
    return {
      evidence: "confirmed",
      conditions: [
        {
          dedupeKey: ADMIN_WEB_MEMORY_CONDITION_KEY,
          severity: "critical",
          title: "WEB memory pressure is critical",
          targetLabel: "WEB process RSS is at least 90% of the configured memory limit.",
          targetHref: ADMIN_WEB_MEMORY_HREF,
        },
      ],
    };
  }
  return { evidence: "confirmed", conditions: [] };
}
