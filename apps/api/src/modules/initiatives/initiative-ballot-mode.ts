import { resolveInitiativeLifecycleProfile, resolvePublicChoiceBallotMode, type Initiative } from "@hu/types";

import { isValidPublicationTimestamp } from "./resolve-first-published-at.js";

export type SelectableInitiativeBallotMode = "SELECT_ONE_CANDIDATE" | "SELECT_MULTIPLE_CANDIDATES";

export class InitiativeBallotModeError extends Error {
  constructor(
    message: string,
    readonly code: "INITIATIVE_BALLOT_MODE_INVALID" | "INITIATIVE_BALLOT_MODE_LOCKED",
  ) {
    super(message);
  }

  get status(): 400 | 409 {
    return this.code === "INITIATIVE_BALLOT_MODE_LOCKED" ? 409 : 400;
  }
}

export function readInitiativeBallotMode(
  value: unknown,
  options: { isPublicChoice: boolean; allowLegacyEcho: true },
): Initiative["metadata"]["ballotMode"];
export function readInitiativeBallotMode(
  value: unknown,
  options: { isPublicChoice: boolean; allowLegacyEcho?: false },
): SelectableInitiativeBallotMode | undefined;
export function readInitiativeBallotMode(
  value: unknown,
  { isPublicChoice, allowLegacyEcho }: { isPublicChoice: boolean; allowLegacyEcho?: boolean },
): Initiative["metadata"]["ballotMode"] {
  if (value === undefined) {
    return undefined;
  }
  if (!isPublicChoice) {
    throw new InitiativeBallotModeError(
      "ballotMode is only valid for PUBLIC_CHOICE initiatives.",
      "INITIATIVE_BALLOT_MODE_INVALID",
    );
  }
  if (
    value === "SELECT_ONE_CANDIDATE" ||
    value === "SELECT_MULTIPLE_CANDIDATES" ||
    (allowLegacyEcho && value === "SUPPORT_OPPOSE")
  ) {
    return value;
  }
  throw new InitiativeBallotModeError(
    'ballotMode must be "SELECT_ONE_CANDIDATE" or "SELECT_MULTIPLE_CANDIDATES".',
    "INITIATIVE_BALLOT_MODE_INVALID",
  );
}

export function resolveInitiativeBallotModeUpdate(
  initiative: Initiative,
  input: unknown,
): Initiative["metadata"]["ballotMode"] {
  const storedMode = initiative.metadata.ballotMode;
  const requestedMode = readInitiativeBallotMode(input, {
    isPublicChoice: resolveInitiativeLifecycleProfile(initiative.lifecycleProfile) === "PUBLIC_CHOICE",
    allowLegacyEcho: true,
  });
  if (requestedMode === undefined || requestedMode === resolvePublicChoiceBallotMode(storedMode)) {
    // Omitted and unchanged values preserve the exact stored value, including
    // legacy SUPPORT_OPPOSE and older records with no persisted field.
    return storedMode;
  }
  if (
    initiative.lifecyclePhase !== "draft" ||
    isValidPublicationTimestamp(initiative.firstPublishedAt) ||
    initiative.timeline.some(({ eventType }) =>
      eventType === "initiative_published" ||
      eventType === "initiative_projected" ||
      eventType === "initiative_republished",
    )
  ) {
    throw new InitiativeBallotModeError(
      "Voting mode is locked after first publication.",
      "INITIATIVE_BALLOT_MODE_LOCKED",
    );
  }
  // SUPPORT_OPPOSE is accepted only as an unchanged echo of a legacy record.
  return readInitiativeBallotMode(requestedMode, { isPublicChoice: true });
}
