import type {
  AssistantAnalyticsPeriod,
  AssistantAnalyticsReport,
  AssistantDiagnosticsView,
  AssistantOperationalSettingsInput,
} from "@hu/types";

import { apiRequest } from "../../lib/api-client";

export function fetchAdminAssistantAnalytics(
  period: AssistantAnalyticsPeriod,
): Promise<AssistantAnalyticsReport> {
  return apiRequest<AssistantAnalyticsReport>(
    `/api/v1/admin/analytics/assistant?period=${encodeURIComponent(period)}`,
  );
}

function withDiagnosticsLocale(path: string, locale?: string): string {
  const trimmed = locale?.trim();
  return trimmed ? `${path}?locale=${encodeURIComponent(trimmed)}` : path;
}

export function fetchAdminAssistantDiagnostics(locale?: string): Promise<AssistantDiagnosticsView> {
  return apiRequest<AssistantDiagnosticsView>(
    withDiagnosticsLocale("/api/v1/admin/diagnostics/assistant", locale),
  );
}

export function updateAdminAssistantOperations(
  input: AssistantOperationalSettingsInput,
  locale?: string,
): Promise<AssistantDiagnosticsView> {
  return apiRequest<AssistantDiagnosticsView>(
    withDiagnosticsLocale("/api/v1/admin/diagnostics/assistant/operations", locale),
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
}
