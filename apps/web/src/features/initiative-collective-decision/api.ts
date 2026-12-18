import type {
  CastInitiativeDecisionVotePayload,
  InitiativeCollectiveDecisionMetrics,
  InitiativeDecisionVote,
  PublicInitiativeCollectiveDecisionListItem,
  PublicInitiativeCollectiveDecisionProjection,
} from "@hu/types";

import { ApiRequestError, apiRequest, fetchPublicInitiativeList } from "../../lib/api-client";

export interface PublicInitiativeCollectiveDecisionsResponse {
  decisions: PublicInitiativeCollectiveDecisionListItem[];
  metrics: InitiativeCollectiveDecisionMetrics;
}

const EMPTY_METRICS: InitiativeCollectiveDecisionMetrics = {
  decisionCount: 0,
  openedCount: 0,
  closedCount: 0,
  cancelledCount: 0,
};

export async function listPublicInitiativeCollectiveDecisions(
  initiativeId: string,
): Promise<PublicInitiativeCollectiveDecisionsResponse> {
  const result = await fetchPublicInitiativeList<
    PublicInitiativeCollectiveDecisionListItem,
    InitiativeCollectiveDecisionMetrics
  >(
    `/api/v1/public/initiatives/${encodeURIComponent(initiativeId)}/collective-decisions`,
    EMPTY_METRICS,
  );

  return {
    decisions: result.items,
    metrics: result.metrics,
  };
}

export async function getPublicInitiativeCollectiveDecision(
  decisionId: string,
): Promise<PublicInitiativeCollectiveDecisionProjection | null> {
  try {
    return await apiRequest<PublicInitiativeCollectiveDecisionProjection>(
      `/api/v1/public/initiative-collective-decisions/${encodeURIComponent(decisionId)}`,
    );
  } catch {
    return null;
  }
}

export async function getPublicInitiativeCollectiveDecisionOrThrow(
  decisionId: string,
): Promise<PublicInitiativeCollectiveDecisionProjection> {
  return apiRequest<PublicInitiativeCollectiveDecisionProjection>(
    `/api/v1/public/initiative-collective-decisions/${encodeURIComponent(decisionId)}`,
  );
}

export async function getMyInitiativeDecisionVote(
  decisionId: string,
): Promise<InitiativeDecisionVote | null> {
  return apiRequest<InitiativeDecisionVote | null>(
    `/api/v1/initiative-collective-decisions/${encodeURIComponent(decisionId)}/my-vote`,
  );
}

export function isPublicChoiceBallotModeStaleError(error: unknown): boolean {
  return error instanceof ApiRequestError && error.meta?.code === "PUBLIC_CHOICE_BALLOT_MODE_STALE";
}

function decisionVotePath(decisionId: string, ballotModeRevision?: number, candidateId?: string): string {
  const root = `/api/v1/initiative-collective-decisions/${encodeURIComponent(decisionId)}/vote`;
  const candidate = candidateId === undefined ? "" : `/candidates/${encodeURIComponent(candidateId)}`;
  const revision = ballotModeRevision === undefined ? "" : `?ballotModeRevision=${ballotModeRevision}`;
  return `${root}${candidate}${revision}`;
}

/**
 * Lifecycle UX Pack 01 / Pack 02A — cast or change vote.
 * credentials:include carries auth cookies and visitor cookie when present.
 * Server resolves actor identity; never send participantId from the client.
 */
export async function castOrUpdateInitiativeDecisionVote(
  decisionId: string,
  payload: CastInitiativeDecisionVotePayload | InitiativeDecisionVote["choice"],
  ballotModeRevision?: number,
): Promise<InitiativeDecisionVote> {
  const body: CastInitiativeDecisionVotePayload =
    typeof payload === "string" ? { choice: payload } : payload;

  return apiRequest<InitiativeDecisionVote>(
    decisionVotePath(decisionId, ballotModeRevision),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
  );
}

/**
 * Pack 04 — clear the caller's effective Decision Vote (Select → Recall).
 * Backend: DELETE /api/v1/initiative-collective-decisions/:decisionId/vote
 * credentials:include (auth cookies / visitor cookie).
 */
export async function recallInitiativeDecisionVote(
  decisionId: string,
  ballotModeRevision?: number,
): Promise<void> {
  await apiRequest<null>(
    decisionVotePath(decisionId, ballotModeRevision),
    { method: "DELETE" },
  );
}

/** Multi-candidate ballots remove only this selection and return the remaining private ballot. */
export async function removeInitiativeDecisionCandidateVote(
  decisionId: string,
  candidateId: string,
  ballotModeRevision?: number,
): Promise<InitiativeDecisionVote | null> {
  return apiRequest<InitiativeDecisionVote | null>(
    decisionVotePath(decisionId, ballotModeRevision, candidateId),
    { method: "DELETE" },
  );
}
