import type { Initiative, PublicChoiceBallotMode } from "@hu/types";

import { ApiRequestError } from "../../lib/api-client";

export type SelectableInitiativeBallotMode = Exclude<PublicChoiceBallotMode, "SUPPORT_OPPOSE">;

export function isSelectableInitiativeBallotMode(value: string): value is SelectableInitiativeBallotMode {
  return value === "SELECT_ONE_CANDIDATE" || value === "SELECT_MULTIPLE_CANDIDATES";
}

export function isInitiativeVotingModeEditable(
  initiative: Pick<Initiative, "lifecycleProfile" | "lifecyclePhase" | "firstPublishedAt" | "timeline">,
): boolean {
  return (
    initiative.lifecycleProfile === "PUBLIC_CHOICE" &&
    initiative.lifecyclePhase === "draft" &&
    !Number.isFinite(Date.parse(initiative.firstPublishedAt ?? "")) &&
    !initiative.timeline.some(({ eventType }) =>
      eventType === "initiative_published" ||
      eventType === "initiative_projected" ||
      eventType === "initiative_republished",
    )
  );
}

export function isInitiativeVotingModeLockedError(error: unknown): boolean {
  return error instanceof ApiRequestError && error.meta?.code === "INITIATIVE_BALLOT_MODE_LOCKED";
}
