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

export function fetchAdminAssistantDiagnostics(): Promise<AssistantDiagnosticsView> {
  return apiRequest<AssistantDiagnosticsView>("/api/v1/admin/diagnostics/assistant");
}

export function updateAdminAssistantOperations(
  input: AssistantOperationalSettingsInput,
): Promise<AssistantDiagnosticsView> {
  return apiRequest<AssistantDiagnosticsView>("/api/v1/admin/diagnostics/assistant/operations", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}
