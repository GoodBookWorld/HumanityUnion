import type {
  Initiative,
  InitiativeCoverMedia,
  ParticipationScope,
  PublicChoiceBallotMode,
  PublicInitiativeProjection,
} from "@hu/types";

import { apiRequest } from "../../lib/api-client";
import type { SelectableInitiativeBallotMode } from "./initiative-voting-mode";

export interface CreateInitiativeDraftInput {
  title: string;
  description: string;
  communityAssociation?: string;
  /** Required for STANDARD; omitted for PUBLIC_CHOICE. */
  activityArea?: string;
  activityAreaOther?: string;
  participationScope?: ParticipationScope;
  imageUrl?: string;
  imageAltText?: string;
  /** UX Evolution Pack 03 */
  coverMedia?: InitiativeCoverMedia;
  startDate?: string;
  completionDate?: string;
  sourceNewsId?: string;
  countrySlug?: string;
  regionSlug?: string;
  communitySlug?: string;
  /**
   * Lifecycle Finalization Phase 05A — explicit route selector.
   * STANDARD (default) or PUBLIC_CHOICE. Never inferred silently.
   */
  lifecycleProfile?: "STANDARD" | "PUBLIC_CHOICE";
  /** PUBLIC_CHOICE ballot mode only. */
  ballotMode?: SelectableInitiativeBallotMode;
}

export interface SaveInitiativeDraftInput {
  title?: string;
  description?: string;
  communityAssociation?: string;
  activityArea?: string;
  activityAreaOther?: string;
  participationScope?: ParticipationScope;
  countrySlug?: string;
  regionSlug?: string;
  region?: string;
  imageUrl?: string;
  imageAltText?: string;
  /** UX Evolution Pack 03 */
  coverMedia?: InitiativeCoverMedia;
  /** UX Evolution Pack 03 — explicit "Remove Media" action. */
  clearCoverMedia?: boolean;
  startDate?: string;
  completionDate?: string;
  clearSourceReferences?: boolean;
  /** Never-published PUBLIC_CHOICE drafts only. */
  ballotMode?: SelectableInitiativeBallotMode;
}

/** @deprecated Legacy bootstrap community options retained for revision workspace compatibility. */
export const INITIATIVE_COMMUNITY_OPTIONS = [
  {
    slug: "nelson-community-garden",
    label: "Nelson Community Garden",
  },
  {
    slug: "kootenay-lake-protection-society",
    label: "Kootenay Lake Protection Society",
  },
] as const;

export async function listInitiatives(): Promise<Initiative[]> {
  return apiRequest<Initiative[]>("/api/v1/initiatives");
}

export async function listMyInitiatives(): Promise<Initiative[]> {
  return apiRequest<Initiative[]>("/api/v1/initiatives/mine");
}

export async function getInitiativeById(initiativeId: string): Promise<Initiative> {
  return apiRequest<Initiative>(`/api/v1/initiatives/${encodeURIComponent(initiativeId)}`);
}

export async function getPublicInitiative(
  initiativeId: string,
): Promise<PublicInitiativeProjection> {
  return apiRequest<PublicInitiativeProjection>(
    `/api/v1/public/initiatives/${encodeURIComponent(initiativeId)}`,
  );
}

export async function createInitiativeDraft(
  input: CreateInitiativeDraftInput,
): Promise<Initiative> {
  return apiRequest<Initiative>("/api/v1/initiatives/draft", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input),
  });
}

export async function saveInitiativeDraft(
  initiativeId: string,
  input: SaveInitiativeDraftInput,
): Promise<Initiative> {
  return apiRequest<Initiative>(`/api/v1/initiatives/${encodeURIComponent(initiativeId)}/draft`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input),
  });
}

export async function updatePublishedInitiative(
  initiativeId: string,
  input: SaveInitiativeDraftInput,
): Promise<Initiative> {
  return apiRequest<Initiative>(
    `/api/v1/initiatives/${encodeURIComponent(initiativeId)}/published`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
}

export interface PublishedInitiativeVotingMode {
  ballotMode: PublicChoiceBallotMode;
  ballotModeRevision: number;
  editable: boolean;
}

function initiativeVotingModePath(initiativeId: string): string {
  return `/api/v1/initiatives/${encodeURIComponent(initiativeId)}/voting-mode`;
}

export async function getPublishedInitiativeVotingMode(
  initiativeId: string,
): Promise<PublishedInitiativeVotingMode> {
  return apiRequest<PublishedInitiativeVotingMode>(initiativeVotingModePath(initiativeId));
}

export async function changePublishedInitiativeVotingMode(
  initiativeId: string,
  ballotMode: SelectableInitiativeBallotMode,
  expectedBallotModeRevision: number,
): Promise<PublishedInitiativeVotingMode> {
  return apiRequest<PublishedInitiativeVotingMode>(initiativeVotingModePath(initiativeId), {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ballotMode, expectedBallotModeRevision, confirmed: true }),
  });
}

export async function publishInitiative(initiativeId: string): Promise<Initiative> {
  return apiRequest<Initiative>(`/api/v1/initiatives/${encodeURIComponent(initiativeId)}/publish`, {
    method: "POST",
  });
}

export async function republishInitiative(
  initiativeId: string,
  input: SaveInitiativeDraftInput = {},
): Promise<Initiative> {
  return apiRequest<Initiative>(
    `/api/v1/initiatives/${encodeURIComponent(initiativeId)}/republish`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
}

export async function archiveInitiative(initiativeId: string): Promise<Initiative> {
  return apiRequest<Initiative>(`/api/v1/initiatives/${encodeURIComponent(initiativeId)}/archive`, {
    method: "POST",
  });
}

/** Pack 04 — Author closes Public Choice election voting. */
export async function closePublicChoiceElection(initiativeId: string): Promise<unknown> {
  return apiRequest(
    `/api/v1/initiatives/${encodeURIComponent(initiativeId)}/public-choice/close-election`,
    { method: "POST" },
  );
}

/**
 * Initiative UX Pack 01.1 — permanently removes an unpublished Draft
 * Initiative owned by the current Author. Server-side rejects anything
 * that is not still `"draft"` (or not owned by the caller), so this can
 * never be used to remove a published/archived Initiative.
 */
export async function deleteInitiativeDraft(initiativeId: string): Promise<void> {
  await apiRequest<null>(`/api/v1/initiatives/${encodeURIComponent(initiativeId)}/draft`, {
    method: "DELETE",
  });
}

/** @deprecated Use createInitiativeDraft for the lifecycle workflow. Delegates to POST /draft. */
export async function createInitiative(input: CreateInitiativeDraftInput): Promise<Initiative> {
  return createInitiativeDraft(input);
}
