import type { Initiative, InitiativeLifecyclePhase, TimelineEvent } from "@hu/types";

/**
 * First publication date for public cards.
 *
 * Priority:
 * 1. A valid stored `firstPublishedAt`. This is the server clock captured on
 *    the successful transition to `lifecyclePhase: "projected"`.
 * 2. Historical evidence, and only after that transition completed
 *    (`projected`, or `archived` after a projection event exists):
 *    a. The earliest `initiative_projected` event timestamp. That timestamp
 *       is written when the projected update is applied, so it is the
 *       successful projection instant.
 *    b. `metadata.projectedAt` on that same event. `publishInitiative`
 *       stores the clock it captured at the start of the publication call.
 *       It is slightly earlier than the projected write and is used only
 *       when the event timestamp itself is not a valid instant.
 *    c. The earliest `initiative_published` timestamp, only when the phase
 *       is already `projected`. That event is the intermediate step inside
 *       the same publication call. Phase `projected` is what establishes
 *       that the call finished. An initiative still in `published`, or an
 *       archived initiative that never recorded `initiative_projected`,
 *       does not yield a date from this event.
 *
 * Not used: `createdAt`, `updatedAt`, search timestamps, later revision
 * `publishedAt` values, or administrative restore/unblock times.
 *
 * This function does not write.
 */
export function resolveFirstPublishedAt(
  initiative: Pick<Initiative, "firstPublishedAt" | "lifecyclePhase" | "timeline">,
): string | null {
  const stored = validInstant(initiative.firstPublishedAt);
  if (stored) {
    return stored;
  }

  if (!projectionCompleted(initiative.lifecyclePhase, initiative.timeline)) {
    return null;
  }

  const projected = earliestEvent(initiative.timeline, "initiative_projected");
  if (!projected) {
    if (initiative.lifecyclePhase !== "projected") {
      return null;
    }
    return earliestEventTimestamp(initiative.timeline, "initiative_published");
  }

  return (
    validInstant(projected.timestamp) ??
    validInstant(projected.metadata.projectedAt) ??
    (initiative.lifecyclePhase === "projected"
      ? earliestEventTimestamp(initiative.timeline, "initiative_published")
      : null)
  );
}

export function isValidPublicationTimestamp(value: unknown): value is string {
  return validInstant(value) !== null;
}

function projectionCompleted(
  phase: InitiativeLifecyclePhase,
  timeline: readonly TimelineEvent[],
): boolean {
  if (phase === "projected") {
    return true;
  }
  if (phase === "archived") {
    return timeline.some((event) => event.eventType === "initiative_projected");
  }
  return false;
}

function earliestEvent(
  timeline: readonly TimelineEvent[],
  eventType: string,
): TimelineEvent | null {
  let selected: TimelineEvent | null = null;
  let selectedTime = Number.POSITIVE_INFINITY;

  for (const event of timeline) {
    if (event.eventType !== eventType) {
      continue;
    }
    const timestamp = validInstant(event.timestamp);
    const time = timestamp ? Date.parse(timestamp) : Number.POSITIVE_INFINITY;
    if (!selected || time < selectedTime) {
      selected = event;
      selectedTime = time;
    }
  }

  return selected;
}

function earliestEventTimestamp(
  timeline: readonly TimelineEvent[],
  eventType: string,
): string | null {
  const event = earliestEvent(timeline, eventType);
  return event ? validInstant(event.timestamp) : null;
}

function validInstant(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(trimmed)) {
    return null;
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) {
    return null;
  }
  return trimmed;
}
