import type {
  AdminEditorActivityResponse,
  EditorModerationHistoryResponse,
  EditorNotificationCountResponse,
  EditorNotificationListResponse,
} from "@hu/types";

import { apiRequest } from "../../lib/api-client";

export async function fetchEditorNotificationCount(): Promise<EditorNotificationCountResponse> {
  return apiRequest("/api/v1/workspace/editor/notifications/count");
}

export async function fetchEditorNotifications(input?: {
  limit?: number;
}): Promise<EditorNotificationListResponse> {
  const params = new URLSearchParams();
  if (input?.limit !== undefined) {
    params.set("limit", String(input.limit));
  }
  const suffix = params.toString();
  return apiRequest(`/api/v1/workspace/editor/notifications${suffix ? `?${suffix}` : ""}`);
}

export async function dismissEditorNotification(
  editorNotificationId: string,
): Promise<{ dismissed: boolean }> {
  return apiRequest(
    `/api/v1/workspace/editor/notifications/${encodeURIComponent(editorNotificationId)}`,
    { method: "DELETE" },
  );
}

export async function clearEditorNotifications(): Promise<{ dismissed: number }> {
  return apiRequest("/api/v1/workspace/editor/notifications", { method: "DELETE" });
}

export async function fetchEditorModerationHistory(input: {
  action?: string;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
}): Promise<EditorModerationHistoryResponse> {
  const params = new URLSearchParams();
  if (input.action) params.set("action", input.action);
  if (input.from) params.set("from", input.from);
  if (input.to) params.set("to", input.to);
  if (input.limit !== undefined) params.set("limit", String(input.limit));
  if (input.offset !== undefined) params.set("offset", String(input.offset));
  const suffix = params.toString();
  return apiRequest(`/api/v1/workspace/editor/moderation-history${suffix ? `?${suffix}` : ""}`);
}

export async function fetchAdminEditorActivity(input: {
  editorParticipantId?: string;
  countryCode?: string;
  action?: string;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
}): Promise<AdminEditorActivityResponse> {
  const params = new URLSearchParams();
  if (input.editorParticipantId) params.set("editorParticipantId", input.editorParticipantId);
  if (input.countryCode) params.set("countryCode", input.countryCode);
  if (input.action) params.set("action", input.action);
  if (input.from) params.set("from", input.from);
  if (input.to) params.set("to", input.to);
  if (input.limit !== undefined) params.set("limit", String(input.limit));
  if (input.offset !== undefined) params.set("offset", String(input.offset));
  const suffix = params.toString();
  return apiRequest(`/api/v1/admin/editors/activity${suffix ? `?${suffix}` : ""}`);
}
