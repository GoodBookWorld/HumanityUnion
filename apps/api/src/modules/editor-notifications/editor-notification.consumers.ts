/**
 * HU-EDITOR-PANEL-04 — project existing InitiativePublished events into Editor inboxes.
 * Does not replay historical inventory and never writes Admin notification rows.
 */
import type { CanonicalDomainEventEnvelope } from "../../infrastructure/events/domain-event.js";
import { projectEditorNotificationForPublishedInitiative } from "./editor-notification.service.js";

export const EDITOR_NOTIFICATIONS_INITIATIVE_PUBLISHED_CONSUMER_ID =
  "editor.notifications.initiative-published.v1" as const;

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export async function handleInitiativePublishedEditorNotification(
  envelope: CanonicalDomainEventEnvelope,
): Promise<void> {
  const payload =
    envelope.payload && typeof envelope.payload === "object"
      ? (envelope.payload as Record<string, unknown>)
      : {};
  const initiativeId = asString(payload.initiativeId);
  if (!initiativeId) {
    return;
  }
  await projectEditorNotificationForPublishedInitiative({
    initiativeId,
    sourceEventId: envelope.eventId,
    createdAt: envelope.metadata.occurredAt,
  });
}
