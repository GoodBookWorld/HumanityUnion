/**
 * HU-EDITOR-PANEL-02 — shared contracts for later territorial Editor features.
 * These helpers are not used by existing Editor moderation lists.
 */
import { normalizeCountryInput } from "@hu/geography";

export const EDITOR_TRAFFIC_METRIC_KIND = "visitor-origin" as const;
export const EDITOR_PAGE_ANALYTICS_METRIC_KIND = "content-territory" as const;

export const EDITOR_RRP_ACCESS_KIND = "aggregate-plus-public-representatives" as const;
export const EDITOR_MODERATION_HISTORY_SCOPE = "own-authorized-actions" as const;
export const EDITOR_NOTIFICATIONS_EXCLUDE_ADMIN_OPERATIONAL_ALERTS = true as const;

/**
 * Later civic analytics exclude World-scoped initiatives even when they have
 * local affiliations. Existing Editor moderation lists remain unchanged.
 */
export function isWorldScopedInitiativeExcludedFromTerritorialCivicAnalytics(input: {
  participationScope?: string | null;
}): boolean {
  return String(input.participationScope ?? "")
    .trim()
    .toLowerCase() === "world";
}

export function rejectUntrustedEditorCountryParameter(input: {
  grantCountryCode: string;
  clientCountryCode?: string | null;
}): void {
  const client = input.clientCountryCode?.trim();
  if (!client) {
    return;
  }
  const normalized = normalizeCountryInput(client);
  const grant = normalizeCountryInput(input.grantCountryCode);
  if (!normalized || !grant || normalized !== grant) {
    const error = new Error("Territory is derived from the authenticated Editor grant.");
    error.name = "AdministrationScopeMismatchError";
    throw error;
  }
}
