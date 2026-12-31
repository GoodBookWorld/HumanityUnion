/**
 * HU-EDITOR-PANEL-03 — Civic Activity Analytics for Admin and Country Editor.
 * Current inventory is distinct from period events. Historical snapshots are not reconstructed.
 */
import type {
  CivicActivityAnalyticsResponse,
  CivicActivityMetricInventory,
  CivicActivityPeriodEvents,
  CivicMetricValue,
  EditorAnalyticsPeriod,
  Initiative,
  InitiativeDecisionVote,
} from "@hu/types";
import { EDITOR_ANALYTICS_PERIODS, resolveInitiativeLifecycleProfile, resolvePublicChoiceBallotMode } from "@hu/types";
import { normalizeCountryInput } from "@hu/geography";

import { isMongoConfigured } from "../../infrastructure/mongodb/mongo-config.js";
import { AdministrationForbiddenError } from "../administration/administration.errors.js";
import { countVerifiedActiveAuthUsers, findAuthUserById } from "../auth/auth-user.repository.js";
import { assertActiveCountryEditorCapability } from "../editor-grants/editor-grant.authorization.js";
import { rejectForgedEditorCountryParameter } from "../editor-grants/editor-country-scope.js";
import { isWorldScopedInitiativeExcludedFromTerritorialCivicAnalytics } from "../editor-grants/editor-territorial-read.contracts.js";
import { countApprovedCommentsForInitiativeIds } from "../initiative-comments/initiative-comment.memory.store.js";
import { countApprovedCommentsForInitiativeIdsMongo } from "../initiative-comments/initiative-comment.mongo.repository.js";
import { isInitiativeCommentMongoMode } from "../initiative-comments/initiative-comment.service.js";
import { listDecisions } from "../initiative-collective-decision/initiative-collective-decision.store.js";
import { listAllVotes } from "../initiative-decision-vote/initiative-decision-vote.store.js";
import { readCandidateSelections } from "../initiative-decision-vote/initiative-decision-vote-selection.js";
import { listCommitments } from "../initiative-implementation-commitment/initiative-implementation-commitment.store.js";
import { listTrackings } from "../initiative-implementation-tracking/initiative-implementation-tracking.store.js";
import { listImpacts } from "../initiative-public-impact/initiative-public-impact.store.js";
import { countSupportSignalsForInitiativeIds } from "../initiative-support/initiative-support.memory.store.js";
import { countSupportSignalsForInitiativeIdsMongo } from "../initiative-support/initiative-support.mongo.repository.js";
import {
  INITIATIVE_SUPPORT_PERSISTENCE_KEY,
  isEngagementMongoMode,
} from "../../infrastructure/mongodb/resolve-engagement-persistence.js";
import { resolveInitiativeSearchGeography } from "../initiatives/initiative-geography.js";
import { isInitiativeEligibleForPublicProjection } from "../initiatives/initiative-public-projection.access.js";
import { listInitiatives } from "../initiatives/initiative.store.js";
import { countVerifiedParticipantsByCountry } from "../member-profile/member-profile.repository.js";
import {
  countActiveMembershipMembers,
  countActiveMembershipMembersByCountry,
} from "../membership/membership.repository.js";
import { listResponses } from "../official-response/official-response.store.js";
import { listPublishedArchiveRecords } from "../public-civic-archive/public-civic-archive.store.js";
import { percentChange, resolveInsightsPeriodWindow } from "../traffic-analytics/traffic-insights-period.js";

const DEMONSTRATION_INITIATIVE_ID_PREFIX = "initiative-bootstrap-";
const PUBLIC_DECISION_STATUSES = new Set(["opened", "closed", "cancelled"]);
const PUBLIC_COMMITMENT_STATUSES = new Set(["published", "withdrawn", "completed"]);
const PUBLIC_TRACKING_STATUSES = new Set(["active", "completed", "archived"]);
const PUBLIC_IMPACT_STATUSES = new Set(["published", "verified", "archived"]);
const PUBLIC_RESPONSE_STATUSES = new Set(["published", "archived"]);

function available(value: number, kind: CivicMetricValue["kind"]): CivicMetricValue {
  return { available: true, value, kind };
}

function unavailable(reason: string, kind: CivicMetricValue["kind"]): CivicMetricValue {
  return { available: false, reason, kind };
}

function inWindow(iso: string | undefined, start: string | null, end: string): boolean {
  if (!iso) {
    return false;
  }
  if (start && iso < start) {
    return false;
  }
  return iso < end;
}

function isEligibleInitiative(initiative: Initiative, countryCode: string | null): boolean {
  if (initiative.initiativeId.startsWith(DEMONSTRATION_INITIATIVE_ID_PREFIX)) {
    return false;
  }
  if (!isInitiativeEligibleForPublicProjection(initiative)) {
    return false;
  }
  const world = isWorldScopedInitiativeExcludedFromTerritorialCivicAnalytics({
    participationScope: initiative.metadata.participationScope,
  });
  if (!countryCode) {
    return true;
  }
  if (world) {
    return false;
  }
  const geography = resolveInitiativeSearchGeography(initiative);
  return geography.country === countryCode;
}

function isPublicChoice(initiative: Initiative): boolean {
  return resolveInitiativeLifecycleProfile(initiative.lifecycleProfile) === "PUBLIC_CHOICE";
}

async function countComments(initiativeIds: string[], window?: { startInclusive: Date | null; endExclusive: Date }): Promise<CivicMetricValue> {
  try {
    const value = isInitiativeCommentMongoMode()
      ? await countApprovedCommentsForInitiativeIdsMongo(initiativeIds, window)
      : countApprovedCommentsForInitiativeIds(
          initiativeIds,
          window
            ? {
                startInclusive: window.startInclusive?.toISOString() ?? null,
                endExclusive: window.endExclusive.toISOString(),
              }
            : undefined,
        );
    return available(value, window ? "period-event" : "inventory");
  } catch {
    return unavailable("Discussion activity could not be read.", window ? "period-event" : "inventory");
  }
}

async function countSupport(initiativeIds: string[], window?: { startInclusive: Date | null; endExclusive: Date }): Promise<CivicMetricValue> {
  try {
    const value = isEngagementMongoMode(INITIATIVE_SUPPORT_PERSISTENCE_KEY)
      ? await countSupportSignalsForInitiativeIdsMongo(initiativeIds, window)
      : countSupportSignalsForInitiativeIds(
          initiativeIds,
          window
            ? {
                startInclusive: window.startInclusive?.toISOString() ?? null,
                endExclusive: window.endExclusive.toISOString(),
              }
            : undefined,
        );
    return available(value, window ? "period-event" : "inventory");
  } catch {
    return unavailable("Initiative support activity could not be read.", window ? "period-event" : "inventory");
  }
}

interface VoteTotals {
  votes: number;
  candidateSelections: number;
  uniqueParticipants: number;
}

function tallyVotes(
  votes: readonly InitiativeDecisionVote[],
  decisionById: Map<string, { initiativeId: string; ballotMode: ReturnType<typeof resolvePublicChoiceBallotMode> }>,
  window?: { start: string | null; end: string },
): VoteTotals {
  const unique = new Set<string>();
  let voteCount = 0;
  let candidateSelections = 0;
  for (const vote of votes) {
    const decision = decisionById.get(vote.decisionId);
    if (!decision) {
      continue;
    }
    if (window && !inWindow(vote.castAt, window.start, window.end)) {
      continue;
    }
    voteCount += 1;
    candidateSelections += readCandidateSelections(vote, decision.ballotMode).length;
    const identity = vote.participantId?.trim() || vote.visitorKey?.trim();
    if (identity) {
      unique.add(identity);
    }
  }
  return { votes: voteCount, candidateSelections, uniqueParticipants: unique.size };
}

async function countPeople(countryCode: string | null): Promise<{
  participants: CivicMetricValue;
  members: CivicMetricValue;
}> {
  if (!isMongoConfigured()) {
    return {
      participants: unavailable("Participant counts require persistence.", "inventory"),
      members: unavailable("Member counts require persistence.", "inventory"),
    };
  }
  try {
    if (!countryCode) {
      const verified = await countVerifiedActiveAuthUsers();
      const members = await countActiveMembershipMembers();
      return {
        participants: available(Math.max(0, verified - members), "inventory"),
        members: available(members, "inventory"),
      };
    }
    const members = await countActiveMembershipMembersByCountry(countryCode);
    const verified = await countVerifiedParticipantsByCountry(countryCode);
    return {
      participants: available(Math.max(0, verified - members), "inventory"),
      members: available(members, "inventory"),
    };
  } catch {
    return {
      participants: unavailable("Participant counts could not be read.", "inventory"),
      members: unavailable("Member counts could not be read.", "inventory"),
    };
  }
}

async function buildCivicActivity(input: {
  countryCode: string | null;
  period: EditorAnalyticsPeriod;
  now?: Date;
}): Promise<CivicActivityAnalyticsResponse> {
  const window = resolveInsightsPeriodWindow(input.period, input.now ?? new Date());
  const periodStart = window.startInclusive?.toISOString() ?? null;
  const periodEnd = window.endExclusive.toISOString();
  const previousStart = window.previous ? `${window.previous.startDay}T00:00:00.000Z` : null;
  const previousEnd = window.previous
    ? new Date(`${window.previous.endDay}T00:00:00.000Z`)
    : null;
  if (previousEnd) {
    previousEnd.setUTCDate(previousEnd.getUTCDate() + 1);
  }

  const initiatives = listInitiatives().filter((initiative) =>
    isEligibleInitiative(initiative, input.countryCode),
  );
  const initiativeIds = initiatives.map((initiative) => initiative.initiativeId);
  const initiativeIdSet = new Set(initiativeIds);
  const publicChoiceIds = new Set(
    initiatives.filter(isPublicChoice).map((initiative) => initiative.initiativeId),
  );
  const standardIds = new Set(
    initiatives.filter((initiative) => !isPublicChoice(initiative)).map((initiative) => initiative.initiativeId),
  );

  const people = await countPeople(input.countryCode);
  const decisions = listDecisions().filter(
    (decision) =>
      initiativeIdSet.has(decision.initiativeId) && PUBLIC_DECISION_STATUSES.has(decision.status),
  );
  const publicChoiceDecisions = decisions.filter((decision) => publicChoiceIds.has(decision.initiativeId));
  const standardDecisions = decisions.filter((decision) => standardIds.has(decision.initiativeId));
  const decisionLookup = new Map(
    publicChoiceDecisions.map((decision) => {
      const initiative = initiatives.find((item) => item.initiativeId === decision.initiativeId);
      return [
        decision.decisionId,
        {
          initiativeId: decision.initiativeId,
          ballotMode: resolvePublicChoiceBallotMode(initiative?.metadata.ballotMode),
        },
      ] as const;
    }),
  );

  let votes: InitiativeDecisionVote[] | null = null;
  let voteUnavailable: string | null = null;
  try {
    votes = await listAllVotes();
  } catch {
    voteUnavailable = "Public Choice participation could not be read.";
  }

  const inventoryVotes = votes ? tallyVotes(votes, decisionLookup) : null;
  const periodVotes = votes ? tallyVotes(votes, decisionLookup, { start: periodStart, end: periodEnd }) : null;
  const previousVotes =
    votes && previousStart && previousEnd
      ? tallyVotes(votes, decisionLookup, { start: previousStart, end: previousEnd.toISOString() })
      : null;

  const commitments = listCommitments().filter(
    (commitment) =>
      initiativeIdSet.has(commitment.initiativeId) && PUBLIC_COMMITMENT_STATUSES.has(commitment.status),
  );
  const trackings = listTrackings().filter(
    (tracking) =>
      initiativeIdSet.has(tracking.initiativeId) && PUBLIC_TRACKING_STATUSES.has(tracking.status),
  );
  const responses = listResponses().filter(
    (response) =>
      initiativeIdSet.has(response.initiativeId) &&
      PUBLIC_RESPONSE_STATUSES.has(response.publicationStatus),
  );
  const impacts = listImpacts().filter(
    (impact) => initiativeIdSet.has(impact.initiativeId) && PUBLIC_IMPACT_STATUSES.has(impact.status),
  );
  const archive = listPublishedArchiveRecords().filter((record) =>
    initiativeIdSet.has(record.initiativeId),
  );

  const inventory: CivicActivityMetricInventory = {
    participants: people.participants,
    members: people.members,
    publishedStandardInitiatives: available(standardIds.size, "inventory"),
    publicChoiceElections: available(publicChoiceIds.size, "inventory"),
    initiativeSupportSignals: await countSupport(initiativeIds),
    discussionComments: await countComments(initiativeIds),
    publicChoiceVotes: inventoryVotes
      ? available(inventoryVotes.votes, "inventory")
      : unavailable(voteUnavailable ?? "Unavailable", "inventory"),
    publicChoiceCandidateSelections: inventoryVotes
      ? available(inventoryVotes.candidateSelections, "inventory")
      : unavailable(voteUnavailable ?? "Unavailable", "inventory"),
    publicChoiceUniqueParticipants: inventoryVotes
      ? available(inventoryVotes.uniqueParticipants, "inventory")
      : unavailable(voteUnavailable ?? "Unavailable", "inventory"),
    collectiveDecisions: available(standardDecisions.length, "inventory"),
    implementationCommitments: available(commitments.length, "inventory"),
    implementationTracking: available(trackings.length, "inventory"),
    officialResponses: available(responses.length, "inventory"),
    publicImpacts: available(impacts.length, "inventory"),
    civicArchiveRecords: available(archive.length, "inventory"),
  };

  const periodWindow = { startInclusive: window.startInclusive, endExclusive: window.endExclusive };
  const periodEvents: CivicActivityPeriodEvents = {
    initiativeSupportSignals: await countSupport(initiativeIds, periodWindow),
    discussionComments: await countComments(initiativeIds, periodWindow),
    publicChoiceVotes: periodVotes
      ? available(periodVotes.votes, "period-event")
      : unavailable(voteUnavailable ?? "Unavailable", "period-event"),
    publicChoiceCandidateSelections: periodVotes
      ? available(periodVotes.candidateSelections, "period-event")
      : unavailable(voteUnavailable ?? "Unavailable", "period-event"),
    publicChoiceUniqueParticipants: periodVotes
      ? available(periodVotes.uniqueParticipants, "period-event")
      : unavailable(voteUnavailable ?? "Unavailable", "period-event"),
    collectiveDecisionsOpened: available(
      standardDecisions.filter((decision) => inWindow(decision.openedAt ?? decision.createdAt, periodStart, periodEnd))
        .length,
      "period-event",
    ),
    implementationCommitmentsPublished: available(
      commitments.filter((commitment) =>
        inWindow(commitment.publishedAt ?? commitment.createdAt, periodStart, periodEnd),
      ).length,
      "period-event",
    ),
    officialResponsesPublished: available(
      responses.filter((response) =>
        inWindow(response.publishedAt ?? response.createdAt, periodStart, periodEnd),
      ).length,
      "period-event",
    ),
    publicImpactsPublished: available(
      impacts.filter((impact) => inWindow(impact.publishedAt ?? impact.createdAt, periodStart, periodEnd))
        .length,
      "period-event",
    ),
    civicArchiveRecordsArchived: available(
      archive.filter((record) => inWindow(record.archivedAt ?? record.createdAt, periodStart, periodEnd))
        .length,
      "period-event",
    ),
  };

  const previousPeriodEvents: CivicActivityPeriodEvents = {
    initiativeSupportSignals:
      previousStart && previousEnd
        ? await countSupport(initiativeIds, {
            startInclusive: new Date(previousStart),
            endExclusive: previousEnd,
          })
        : unavailable("Previous period is unavailable for all-time.", "period-event"),
    discussionComments:
      previousStart && previousEnd
        ? await countComments(initiativeIds, {
            startInclusive: new Date(previousStart),
            endExclusive: previousEnd,
          })
        : unavailable("Previous period is unavailable for all-time.", "period-event"),
    publicChoiceVotes: previousVotes
      ? available(previousVotes.votes, "period-event")
      : unavailable("Previous period is unavailable.", "period-event"),
    publicChoiceCandidateSelections: previousVotes
      ? available(previousVotes.candidateSelections, "period-event")
      : unavailable("Previous period is unavailable.", "period-event"),
    publicChoiceUniqueParticipants: previousVotes
      ? available(previousVotes.uniqueParticipants, "period-event")
      : unavailable("Previous period is unavailable.", "period-event"),
    collectiveDecisionsOpened:
      previousStart && previousEnd
        ? available(
            standardDecisions.filter((decision) =>
              inWindow(
                decision.openedAt ?? decision.createdAt,
                previousStart,
                previousEnd.toISOString(),
              ),
            ).length,
            "period-event",
          )
        : unavailable("Previous period is unavailable.", "period-event"),
    implementationCommitmentsPublished:
      previousStart && previousEnd
        ? available(
            commitments.filter((commitment) =>
              inWindow(
                commitment.publishedAt ?? commitment.createdAt,
                previousStart,
                previousEnd.toISOString(),
              ),
            ).length,
            "period-event",
          )
        : unavailable("Previous period is unavailable.", "period-event"),
    officialResponsesPublished:
      previousStart && previousEnd
        ? available(
            responses.filter((response) =>
              inWindow(
                response.publishedAt ?? response.createdAt,
                previousStart,
                previousEnd.toISOString(),
              ),
            ).length,
            "period-event",
          )
        : unavailable("Previous period is unavailable.", "period-event"),
    publicImpactsPublished:
      previousStart && previousEnd
        ? available(
            impacts.filter((impact) =>
              inWindow(
                impact.publishedAt ?? impact.createdAt,
                previousStart,
                previousEnd.toISOString(),
              ),
            ).length,
            "period-event",
          )
        : unavailable("Previous period is unavailable.", "period-event"),
    civicArchiveRecordsArchived:
      previousStart && previousEnd
        ? available(
            archive.filter((record) =>
              inWindow(
                record.archivedAt ?? record.createdAt,
                previousStart,
                previousEnd.toISOString(),
              ),
            ).length,
            "period-event",
          )
        : unavailable("Previous period is unavailable.", "period-event"),
  };

  const votesChange =
    periodVotes && previousVotes ? percentChange(periodVotes.votes, previousVotes.votes) : null;
  const commentsChange =
    periodEvents.discussionComments.available && previousPeriodEvents.discussionComments.available
      ? percentChange(periodEvents.discussionComments.value, previousPeriodEvents.discussionComments.value)
      : null;
  const supportChange =
    periodEvents.initiativeSupportSignals.available &&
    previousPeriodEvents.initiativeSupportSignals.available
      ? percentChange(
          periodEvents.initiativeSupportSignals.value,
          previousPeriodEvents.initiativeSupportSignals.value,
        )
      : null;

  return {
    scope: input.countryCode ? "country" : "platform",
    countryCode: input.countryCode,
    period: window.period,
    periodLabel: window.periodLabel,
    periodStart,
    periodEnd,
    inventory,
    periodEvents,
    worldScopedInitiativesIncluded: input.countryCode === null,
    historicalSnapshotsReconstructed: false,
    comparison: window.previous
      ? {
          previousPeriodEvents,
          votesChangePercent: votesChange?.percent ?? null,
          commentsChangePercent: commentsChange?.percent ?? null,
          supportChangePercent: supportChange?.percent ?? null,
          votesIsNew: votesChange?.isNew ?? false,
          commentsIsNew: commentsChange?.isNew ?? false,
          supportIsNew: supportChange?.isNew ?? false,
        }
      : null,
    availablePeriods: EDITOR_ANALYTICS_PERIODS,
  };
}

export async function getAdminCivicActivityAnalytics(input: {
  actorUserId: string;
  period: EditorAnalyticsPeriod;
}): Promise<CivicActivityAnalyticsResponse> {
  const user = await findAuthUserById(input.actorUserId);
  if (!user || user.role !== "admin") {
    throw new AdministrationForbiddenError("Administrator access required.");
  }
  return buildCivicActivity({ countryCode: null, period: input.period });
}

export async function getEditorCivicActivityAnalytics(input: {
  actorUserId: string;
  period: EditorAnalyticsPeriod;
  clientCountryCode?: string | null;
}): Promise<CivicActivityAnalyticsResponse> {
  const { countryCode } = await assertActiveCountryEditorCapability({
    actorUserId: input.actorUserId,
    capability: "CIVIC_ACTIVITY_READ",
  });
  rejectForgedEditorCountryParameter({
    grantCountryCode: countryCode,
    clientCountryCode: input.clientCountryCode,
  });
  const normalized = normalizeCountryInput(countryCode) ?? countryCode;
  return buildCivicActivity({ countryCode: normalized, period: input.period });
}
