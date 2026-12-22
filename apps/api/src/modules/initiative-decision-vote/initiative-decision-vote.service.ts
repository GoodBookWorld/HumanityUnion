import type {
  Initiative,
  InitiativeCollectiveDecision,
  InitiativeDecisionVote,
  InitiativeDecisionVoteChoiceExtended,
  PublicChoiceBallotMode,
  TransitiveInitiativeAncestry,
} from "@hu/types";
import {
  isInitiativeAdministrativelyBlocked,
  isPublicChoiceCandidateElectionBallot,
  resolveInitiativeLifecycleProfile,
  resolvePublicChoiceBallotMode,
  validateVotePayloadForBallotMode,
} from "@hu/types";
import type { ClientSession } from "mongodb";

import type { RequestIdentity } from "../initiatives/identity/request-identity.types.js";
import { getInitiativeById } from "../initiatives/initiative.store.js";
import { getMemberById } from "../member/member-access.js";
import { evaluateStoredDecisionParticipationEligibility } from "../participation-eligibility/participation-eligibility.service.js";
import { getDecisionById } from "../initiative-collective-decision/initiative-collective-decision.store.js";
import {
  PublicChoiceBallotModeStaleError,
  assertCandidateBallotWritable,
  prepareCandidateBallotWrite,
  readCandidateBallotMode,
  withPublicChoiceElectionWrite,
} from "../initiative-collective-decision/public-choice-election-write-boundary.js";
import {
  InitiativeAncestryMissingError,
  ParentArtifactNotFoundError,
  validateTransitiveInitiativeAncestry,
  type InitiativeExistenceChecker,
  type ParentArtifactInitiativeResolver,
} from "../../shared/initiative-ancestry/index.js";
import {
  castOrChangeInitiativeDecisionVote,
  getActiveVoteForParticipant,
  getActiveVoteForVisitor,
  mutateCandidateBallot,
  recallInitiativeDecisionVoteForVoter,
} from "./initiative-decision-vote.store.js";
import { listEffectiveVotesForDecision } from "./list-effective-decision-votes.js";
import { PUBLIC_CHOICE_ELECTION_BLOCKED_INTERACTION_MESSAGE } from "../public-choice-candidate/public-choice-candidate.service.js";
import { listPublicChoiceCandidatesByInitiative } from "../public-choice-candidate/persistence/public-choice-candidate.repository.js";
import { buildBallotAggregates } from "./initiative-decision-vote-ballot-aggregates.js";
import { projectCurrentCandidateBallot } from "./initiative-decision-vote-selection.js";
import { InitiativeDecisionVoteRejection } from "./initiative-decision-vote.errors.js";
import {
  assertVotePayloadMatchesBallotMode,
  validateDecisionVoteCandidateId,
} from "./initiative-decision-vote.validators.js";
import {
  resolveAuthenticatedPublicChoiceVoterCategory,
  visitorPublicChoiceVoterCategory,
} from "./resolve-public-choice-voter-category.js";

export { listEffectiveVotesForDecision } from "./list-effective-decision-votes.js";

export interface CastOrUpdateInitiativeDecisionVoteInput {
  choice: InitiativeDecisionVoteChoiceExtended;
  candidateId?: string;
  ballotModeRevision?: number;
}

/**
 * Initiative Ancestry — Recovery Task 12 (supersedes Task 10's module-local
 * approach; see git history for that prior implementation).
 *
 * Domain classification (unchanged since Task 10): `InitiativeDecisionVote`
 * has NO `initiativeId` field, and `CastOrUpdateInitiativeDecisionVoteInput`
 * carries voting data only. Vote remains **Model C — a participation
 * record**, not an independent civic aggregate root, not a member of
 * `CivicArtifactType`, and not independently Initiative-addressable. Its
 * canonical Initiative ancestry is derived entirely through its parent
 * Collective Decision, and the persisted shape correctly omits
 * `initiativeId`.
 *
 * Ancestry mechanism (Task 12): Recovery Task 11 pinned the executable
 * meaning of `CivicArtifactType`'s `"decision"` member to
 * `initiative-collective-decision` ONLY — explicitly excluding the legacy
 * Activity-scoped `decision` module — via
 * `CIVIC_ARTIFACT_TYPE_CANONICAL_MODULE.decision` in
 * `packages/types/src/domain/initiative-ancestry.ts`. This module is the
 * **first production consumer** of `validateTransitiveInitiativeAncestry`:
 * `resolveVoteInitiativeAncestry` now calls it with
 * `{ parentArtifactType: "decision", parentArtifactId: decisionId }`,
 * using a Vote-local `ParentArtifactInitiativeResolver`
 * (`createVoteParentDecisionResolver`) that resolves exclusively through
 * `initiative-collective-decision.store.js` and imports nothing from
 * `apps/api/src/modules/decision`. If the shared validator is ever invoked
 * with a `parentArtifactType` other than `"decision"`, this resolver fails
 * explicitly (`{ found: false }`) rather than silently resolving another
 * module — unreachable in production, since this module always supplies
 * the literal `"decision"`.
 *
 * Single resolution (Part 5): both the parent resolver and the Initiative
 * existence checker capture their resolved object into a box on first call,
 * so the Collective Decision and Initiative are each looked up exactly
 * once per cast, and reused afterward by `assertDecisionAcceptsVotes` /
 * `evaluateVoteEligibility` — Decision Session is still never looked up
 * (unchanged since Task 10, since Collective Decision's own fields are
 * sufficient for voting eligibility).
 *
 * Error-message compatibility (Part 7): two of the shared validator's
 * failure modes — `ParentArtifactNotFoundError` (decision id resolves to no
 * record) and `InitiativeAncestryMissingError` (no decision id supplied at
 * all) — both mean "the Collective Decision could not be identified," which
 * this module has always surfaced as the plain, widely-conventional
 * `"Collective decision not found."` message used throughout the API (see
 * `initiative-collective-decision.service.ts`,
 * `civic-action-package.service.ts`, etc.). `resolveVoteInitiativeAncestry`
 * translates both back to that exact message so the existing route's
 * "not found" -> 404 substring heuristic and response body remain
 * unchanged, without any route-file changes. `InitiativeIdMalformedError`
 * and `InitiativeNotFoundError` are unchanged in type and message from
 * Task 10 (both already handled by the route's explicit `instanceof`
 * mappings). `ParentArtifactMissingInitiativeAncestryError` (an empty
 * `decision.initiativeId`) denotes a broken stored invariant, not a ballot
 * validation failure. The route logs it and returns a generic server error.
 */
export interface InitiativeDecisionVoteAncestryDependencies {
  readonly getDecision: (decisionId: string) => InitiativeCollectiveDecision | null;
  readonly getInitiative: (initiativeId: string) => Initiative | null;
}

const defaultInitiativeDecisionVoteAncestryDependencies: InitiativeDecisionVoteAncestryDependencies =
  {
    getDecision: getDecisionById,
    getInitiative: getInitiativeById,
  };

/**
 * Production `ParentArtifactInitiativeResolver` for Vote's sole supported
 * transitive parent type, canonical `"decision"`
 * (= `initiative-collective-decision`, per Recovery Task 11). Captures the
 * resolved Collective Decision into `resolvedDecisionBox` so the caller can
 * reuse it after ancestry succeeds instead of looking it up again.
 *
 * Exported so its "fail explicitly for any non-decision parent type" and
 * single-resolution capture behavior can be tested directly, since
 * `resolveVoteInitiativeAncestry` always supplies the literal `"decision"`
 * and can never exercise those branches itself.
 */
export function createVoteParentDecisionResolver(
  getDecision: InitiativeDecisionVoteAncestryDependencies["getDecision"],
  resolvedDecisionBox: { value: InitiativeCollectiveDecision | null },
): ParentArtifactInitiativeResolver {
  return {
    resolveParentInitiativeId(parentArtifactType, parentArtifactId) {
      if (parentArtifactType !== "decision") {
        // Fail explicitly instead of silently resolving another module.
        // Unreachable in production: this adapter is only ever invoked
        // (below) with the literal "decision" parent type.
        return { found: false };
      }

      const decision = getDecision(parentArtifactId);
      resolvedDecisionBox.value = decision;

      return decision ? { found: true, initiativeId: decision.initiativeId } : { found: false };
    },
  };
}

/**
 * Production `InitiativeExistenceChecker` for Vote. Captures the resolved
 * Initiative into `resolvedInitiativeBox` so voter eligibility can reuse it
 * afterward instead of calling `getInitiativeById` again.
 *
 * Exported for the same direct-testability reason as
 * {@link createVoteParentDecisionResolver}.
 */
export function createVoteInitiativeExistenceChecker(
  getInitiative: InitiativeDecisionVoteAncestryDependencies["getInitiative"],
  resolvedInitiativeBox: { value: Initiative | null },
): InitiativeExistenceChecker {
  return {
    initiativeExists(initiativeId) {
      const initiative = getInitiative(initiativeId);
      resolvedInitiativeBox.value = initiative;
      return initiative !== null;
    },
  };
}

/**
 * Exported (in addition to being used internally by
 * `castOrUpdateInitiativeDecisionVote`) so ancestry enforcement can be
 * tested in isolation, without requiring the real, MongoDB-backed Member
 * lookup that the rest of vote casting (`evaluateVoteEligibility`) depends
 * on and that this task does not bring under dependency injection.
 */
export async function resolveVoteInitiativeAncestry(
  decisionId: string,
  deps: InitiativeDecisionVoteAncestryDependencies,
): Promise<{
  decision: InitiativeCollectiveDecision;
  initiative: Initiative;
  ancestry: TransitiveInitiativeAncestry;
}> {
  const resolvedDecisionBox: { value: InitiativeCollectiveDecision | null } = { value: null };
  const resolvedInitiativeBox: { value: Initiative | null } = { value: null };

  let ancestry: TransitiveInitiativeAncestry;

  try {
    ancestry = await validateTransitiveInitiativeAncestry(
      { parentArtifactType: "decision", parentArtifactId: decisionId },
      {
        ...createVoteParentDecisionResolver(deps.getDecision, resolvedDecisionBox),
        ...createVoteInitiativeExistenceChecker(deps.getInitiative, resolvedInitiativeBox),
      },
    );
  } catch (error) {
    if (
      error instanceof ParentArtifactNotFoundError ||
      error instanceof InitiativeAncestryMissingError
    ) {
      throw new InitiativeDecisionVoteRejection("VOTE_DECISION_NOT_FOUND", 404, "Collective decision not found.");
    }

    throw error;
  }

  const decision = resolvedDecisionBox.value;
  const initiative = resolvedInitiativeBox.value;

  if (!decision) {
    // Unreachable: the resolver only reports found:true after storing a
    // non-null decision in the box.
    throw new InitiativeDecisionVoteRejection("VOTE_DECISION_NOT_FOUND", 404, "Collective decision not found.");
  }

  if (!initiative) {
    // Unreachable in practice (see module doc comment above); defensive
    // guard only, matching the pattern used by Tasks 08-10.
    throw new InitiativeDecisionVoteRejection("VOTE_DECISION_NOT_FOUND", 404, "Initiative not found.");
  }

  return { decision, initiative, ancestry };
}

function assertDecisionAcceptsVotes(decision: InitiativeCollectiveDecision): void {
  if (decision.status !== "opened") {
    throw new InitiativeDecisionVoteRejection("VOTE_NOT_OPEN", 409, "Collective decision is not open for voting.");
  }

  const now = Date.parse(new Date().toISOString());

  if (!decision.openedAt || Date.parse(decision.openedAt) > now) {
    throw new InitiativeDecisionVoteRejection("VOTE_WINDOW_NOT_OPEN", 409, "Collective decision voting window is not open yet.");
  }

  if (Date.parse(decision.closesAt) < now) {
    throw new InitiativeDecisionVoteRejection("VOTE_WINDOW_CLOSED", 409, "Collective decision voting window has closed.");
  }
}

/** Fix 08C — election-wide admin freeze blocks Select and Recall. */
function assertPublicChoiceElectionNotAdministrativelyBlocked(initiative: Initiative): void {
  if (isInitiativeAdministrativelyBlocked(initiative)) {
    throw new InitiativeDecisionVoteRejection("VOTE_ELECTION_BLOCKED", 403, PUBLIC_CHOICE_ELECTION_BLOCKED_INTERACTION_MESSAGE);
  }
}

async function evaluateVoteEligibility(
  decision: InitiativeCollectiveDecision,
  initiative: Initiative,
  identity: RequestIdentity,
) {
  const member = await getMemberById(identity.participantId);

  return evaluateStoredDecisionParticipationEligibility({
    participantId: identity.participantId,
    isRegistered: member !== null,
    participantStatus: member?.status ?? "unregistered",
    decisionParticipationScope: decision.participationScope,
    initiativeCommunitySlug: initiative.metadata.communitySlug,
    decisionStatus: decision.status,
    openedAt: decision.openedAt,
    closesAt: decision.closesAt,
    currentTime: new Date().toISOString(),
    priorVoteExists: false,
  });
}

/**
 * Fix 07A — PUBLIC_CHOICE candidate Select/Recall does NOT require Participation Area.
 * STANDARD ternary voting still uses evaluateVoteEligibility (area required).
 */
async function assertPublicChoiceAuthenticatedVoter(participantId: string): Promise<{
  transparencyCohort: "verified" | "unverified";
}> {
  const member = await getMemberById(participantId);
  if (member && member.status !== "active") {
    throw new InitiativeDecisionVoteRejection("VOTE_INACTIVE_PARTICIPANT", 403, "Participant must be active to participate in collective decisions.");
  }

  return { transparencyCohort: "unverified" };
}

function validateVisitorVoteKey(visitorKey: string): string {
  const key = visitorKey.trim();
  if (key.length < 8 || key.length > 128 || !/^[A-Za-z0-9_-]+$/.test(key)) {
    throw new InitiativeDecisionVoteRejection("VOTE_VISITOR_SESSION_INVALID", 400, "Malformed visitor identity.");
  }
  return key;
}

function isCandidateElection(initiative: Initiative): boolean {
  return (
    resolveInitiativeLifecycleProfile(initiative.lifecycleProfile) === "PUBLIC_CHOICE" &&
    isPublicChoiceCandidateElectionBallot(initiative.metadata.ballotMode)
  );
}

export async function readPublicChoiceDecisionBallotState(
  decisionId: string,
  initiative: Initiative,
  session?: ClientSession,
) {
  const fallbackMode = resolvePublicChoiceBallotMode(initiative.metadata.ballotMode);
  return isPublicChoiceCandidateElectionBallot(fallbackMode)
    ? readCandidateBallotMode(decisionId, fallbackMode, session)
    : { ballotMode: fallbackMode, ballotModeRevision: 0 };
}

async function readAtStableVotingMode<T>(
  decisionId: string,
  initiative: Initiative,
  readBallots: () => Promise<T>,
  session?: ClientSession,
) {
  let state = await readPublicChoiceDecisionBallotState(decisionId, initiative, session);
  for (let attempt = 0; attempt < 3; attempt++) {
    const ballots = await readBallots();
    if (state.ballotMode === "SUPPORT_OPPOSE") return { state, ballots };
    // Discard samples taken during a concurrent mode change. This keeps both
    // private selections and public tallies paired with the right ballot rules.
    const after = await readPublicChoiceDecisionBallotState(decisionId, initiative, session);
    if (after.ballotModeRevision === state.ballotModeRevision && after.ballotMode === state.ballotMode) {
      return { state, ballots };
    }
    state = after;
  }
  throw new PublicChoiceBallotModeStaleError();
}

type PrivateVoter = { participantId: string } | { visitorKey: string };
type CandidateVoteRequest =
  | { kind: "cast"; payload: CastOrUpdateInitiativeDecisionVoteInput }
  | { kind: "remove"; candidateId: string }
  | { kind: "recall" };

async function applyCandidateVoteRequest(
  initiativeId: string,
  decisionId: string,
  voter: PrivateVoter,
  request: CandidateVoteRequest,
  deps: InitiativeDecisionVoteAncestryDependencies,
  ballotModeRevision: number | undefined,
): Promise<InitiativeDecisionVote | null> {
  return withPublicChoiceElectionWrite(initiativeId, async () => {
    const { decision, initiative } = await resolveVoteInitiativeAncestry(decisionId, deps);
    if (initiative.initiativeId !== initiativeId || !isCandidateElection(initiative)) {
      if (request.kind !== "remove") throw new PublicChoiceBallotModeStaleError();
      throw new InitiativeDecisionVoteRejection("VOTE_INVALID_BALLOT", 400, "Candidate withdrawal and multi-ballot writes require SELECT_MULTIPLE_CANDIDATES.");
    }

    const ballot = await readPublicChoiceDecisionBallotState(decisionId, initiative);
    if ((ballotModeRevision ?? 0) !== ballot.ballotModeRevision) {
      throw new PublicChoiceBallotModeStaleError();
    }

    assertDecisionAcceptsVotes(decision);
    assertPublicChoiceElectionNotAdministrativelyBlocked(initiative);

    const { ballotMode } = ballot;
    if (request.kind === "remove" && ballotMode !== "SELECT_MULTIPLE_CANDIDATES") {
      throw new InitiativeDecisionVoteRejection("VOTE_INVALID_BALLOT", 400, "Candidate withdrawal and multi-ballot writes require SELECT_MULTIPLE_CANDIDATES.");
    }

    let candidateId: string | undefined;
    if (request.kind === "cast") {
      assertVotePayloadMatchesBallotMode(ballotMode, request.payload);
      if (request.payload.choice === "candidate") {
        candidateId = validateDecisionVoteCandidateId(request.payload.candidateId);
      }
    }

    const participantId = "participantId" in voter ? voter.participantId : undefined;
    // As with legacy Recall, a whole recall does not need to re-evaluate
    // voter category. Other mutations use the existing candidate ballot path.
    const participantEligibility = participantId && request.kind !== "recall"
      ? await assertPublicChoiceAuthenticatedVoter(participantId)
      : null;
    const voterCategory = participantId
      ? (participantEligibility ? await resolveAuthenticatedPublicChoiceVoterCategory(participantId) : undefined)
      : visitorPublicChoiceVoterCategory();

    await prepareCandidateBallotWrite(decision);
    const input = {
      decisionId,
      initiativeId,
      ...voter,
      voterCategory,
      transparencyCohort: participantEligibility?.transparencyCohort ?? ("unverified" as const),
      assertWritable: (session: ClientSession, selectedCandidateId?: string) =>
        assertCandidateBallotWritable(decision, session, selectedCandidateId, {
          ballotMode,
          ballotModeRevision,
        }),
    };

    if (ballotMode === "SELECT_ONE_CANDIDATE" && request.kind !== "remove") {
      return mutateCandidateBallot({
        ...input,
        ballotMode,
        mutation: request.kind === "recall" ? request : candidateId
          ? { kind: "select", candidateId }
          : { kind: "abstain" },
      });
    }
    if (ballotMode === "SELECT_MULTIPLE_CANDIDATES") {
      return mutateCandidateBallot({
        ...input,
        ballotMode,
        mutation: request.kind === "remove"
          ? { kind: "remove", candidateId: validateDecisionVoteCandidateId(request.candidateId) }
          : request.kind === "recall"
            ? request
            : candidateId
              ? { kind: "add", candidateId }
              : { kind: "abstain" },
      });
    }
    throw new PublicChoiceBallotModeStaleError();
  });
}

async function castCandidateVote(
  initiativeId: string,
  decisionId: string,
  voter: PrivateVoter,
  payload: CastOrUpdateInitiativeDecisionVoteInput,
  deps: InitiativeDecisionVoteAncestryDependencies,
): Promise<InitiativeDecisionVote> {
  const vote = await applyCandidateVoteRequest(
    initiativeId, decisionId, voter, { kind: "cast", payload }, deps, payload.ballotModeRevision,
  );
  if (!vote) {
    throw new Error("A candidate selection or abstention must leave an active ballot.");
  }
  return vote;
}

/**
 * Pack 02B — PUBLIC_CHOICE and STANDARD share durable Mongo Decision Vote.
 * VISITOR_TO_PARTICIPANT_VOTE_RECONCILIATION_GAP=YES — identities never auto-merged.
 */
export async function castOrUpdateInitiativeDecisionVote(
  identity: RequestIdentity,
  decisionId: string,
  input: CastOrUpdateInitiativeDecisionVoteInput,
  deps: InitiativeDecisionVoteAncestryDependencies = defaultInitiativeDecisionVoteAncestryDependencies,
): Promise<InitiativeDecisionVote> {
  const { decision, initiative } = await resolveVoteInitiativeAncestry(decisionId, deps);
  if (isCandidateElection(initiative)) {
    return castCandidateVote(
      initiative.initiativeId, decisionId, { participantId: identity.participantId }, input, deps,
    );
  }
  assertDecisionAcceptsVotes(decision);

  const lifecycle = resolveInitiativeLifecycleProfile(initiative.lifecycleProfile);
  if (lifecycle === "PUBLIC_CHOICE") {
    assertPublicChoiceElectionNotAdministrativelyBlocked(initiative);
    assertVotePayloadMatchesBallotMode("SUPPORT_OPPOSE", input);
    const { transparencyCohort } = await assertPublicChoiceAuthenticatedVoter(identity.participantId);
    return castOrChangeInitiativeDecisionVote({
      decisionId,
      initiativeId: initiative.initiativeId,
      participantId: identity.participantId,
      choice: input.choice,
      voterCategory: await resolveAuthenticatedPublicChoiceVoterCategory(identity.participantId),
      transparencyCohort,
    });
  }

  if (input.choice === "candidate" || input.candidateId) {
    throw new InitiativeDecisionVoteRejection("VOTE_INVALID_BALLOT", 400, "Candidate ballots are only valid for PUBLIC_CHOICE.");
  }

  const eligibility = await evaluateVoteEligibility(decision, initiative, identity);

  if (!eligibility.eligible) {
    const stateConflict = eligibility.reasonCode === "decision_not_open"
      || eligibility.reasonCode === "outside_decision_window"
      || eligibility.reasonCode === "already_voted";
    const status = stateConflict ? 409 : 403;
    throw new InitiativeDecisionVoteRejection(eligibility.reasonCode, status, eligibility.explanation);
  }

  return castOrChangeInitiativeDecisionVote({
    decisionId,
    participantId: identity.participantId,
    initiativeId: initiative.initiativeId,
    choice: input.choice,
    transparencyCohort: eligibility.transparencyCohort,
  });
}

export async function castOrUpdateVisitorInitiativeDecisionVote(
  visitorKey: string,
  decisionId: string,
  input: CastOrUpdateInitiativeDecisionVoteInput,
  deps: InitiativeDecisionVoteAncestryDependencies = defaultInitiativeDecisionVoteAncestryDependencies,
): Promise<InitiativeDecisionVote> {
  const key = validateVisitorVoteKey(visitorKey);
  const { decision, initiative } = await resolveVoteInitiativeAncestry(decisionId, deps);
  if (isCandidateElection(initiative)) {
    return castCandidateVote(initiative.initiativeId, decisionId, { visitorKey: key }, input, deps);
  }
  assertDecisionAcceptsVotes(decision);

  const lifecycle = resolveInitiativeLifecycleProfile(initiative.lifecycleProfile);
  if (lifecycle !== "PUBLIC_CHOICE") {
    throw new InitiativeDecisionVoteRejection("VOTE_SIGN_IN_REQUIRED", 403, "Visitor voting is only available for PUBLIC_CHOICE.");
  }

  assertPublicChoiceElectionNotAdministrativelyBlocked(initiative);
  assertVotePayloadMatchesBallotMode("SUPPORT_OPPOSE", input);

  return castOrChangeInitiativeDecisionVote({
    decisionId,
    initiativeId: initiative.initiativeId,
    visitorKey: key,
    choice: input.choice,
    voterCategory: visitorPublicChoiceVoterCategory(),
    transparencyCohort: "unverified",
  });
}

async function projectVoteForCurrentMode(
  decision: InitiativeCollectiveDecision,
  readVote: () => Promise<InitiativeDecisionVote | null>,
): Promise<InitiativeDecisionVote | null> {
  const initiative = getInitiativeById(decision.initiativeId);
  if (initiative && isCandidateElection(initiative)) {
    const { state, ballots } = await readAtStableVotingMode(decision.decisionId, initiative, readVote);
    return projectCurrentCandidateBallot(ballots, state.ballotMode);
  }
  return readVote();
}

export async function getMyInitiativeDecisionVote(
  identity: RequestIdentity,
  decisionId: string,
): Promise<InitiativeDecisionVote | null> {
  const decision = getDecisionById(decisionId);

  if (!decision) {
    throw new InitiativeDecisionVoteRejection("VOTE_DECISION_NOT_FOUND", 404, "Collective decision not found.");
  }

  return projectVoteForCurrentMode(decision, () => getActiveVoteForParticipant(decisionId, identity.participantId));
}

export async function getVisitorInitiativeDecisionVote(
  visitorKey: string,
  decisionId: string,
): Promise<InitiativeDecisionVote | null> {
  const decision = getDecisionById(decisionId);
  if (!decision) {
    throw new InitiativeDecisionVoteRejection("VOTE_DECISION_NOT_FOUND", 404, "Collective decision not found.");
  }
  return projectVoteForCurrentMode(decision, () => getActiveVoteForVisitor(decisionId, visitorKey.trim()));
}

/** Pack 04 — Recall current effective vote (participant or visitor). */
export async function recallInitiativeDecisionVote(
  identity: RequestIdentity,
  decisionId: string,
  deps: InitiativeDecisionVoteAncestryDependencies = defaultInitiativeDecisionVoteAncestryDependencies,
  ballotModeRevision?: number,
): Promise<void> {
  const { decision, initiative } = await resolveVoteInitiativeAncestry(decisionId, deps);
  if (isCandidateElection(initiative)) {
    await applyCandidateVoteRequest(
      initiative.initiativeId, decisionId, { participantId: identity.participantId },
      { kind: "recall" }, deps, ballotModeRevision,
    );
    return;
  }
  assertDecisionAcceptsVotes(decision);
  if (resolveInitiativeLifecycleProfile(initiative.lifecycleProfile) === "PUBLIC_CHOICE") {
    assertPublicChoiceElectionNotAdministrativelyBlocked(initiative);
  }

  const removed = await recallInitiativeDecisionVoteForVoter({ decisionId, participantId: identity.participantId });
  if (!removed) {
    throw new InitiativeDecisionVoteRejection("VOTE_NOT_RECORDED", 409, "No vote to recall.");
  }
}

export async function recallVisitorInitiativeDecisionVote(
  visitorKey: string,
  decisionId: string,
  deps: InitiativeDecisionVoteAncestryDependencies = defaultInitiativeDecisionVoteAncestryDependencies,
  ballotModeRevision?: number,
): Promise<void> {
  const key = validateVisitorVoteKey(visitorKey);
  const { decision, initiative } = await resolveVoteInitiativeAncestry(decisionId, deps);
  if (isCandidateElection(initiative)) {
    await applyCandidateVoteRequest(
      initiative.initiativeId, decisionId, { visitorKey: key }, { kind: "recall" }, deps,
      ballotModeRevision,
    );
    return;
  }
  assertDecisionAcceptsVotes(decision);

  const lifecycle = resolveInitiativeLifecycleProfile(initiative.lifecycleProfile);
  if (lifecycle !== "PUBLIC_CHOICE") {
    throw new InitiativeDecisionVoteRejection("VOTE_SIGN_IN_REQUIRED", 403, "Visitor voting is only available for PUBLIC_CHOICE.");
  }

  assertPublicChoiceElectionNotAdministrativelyBlocked(initiative);

  const removed = await recallInitiativeDecisionVoteForVoter({ decisionId, visitorKey: key });
  if (!removed) {
    throw new InitiativeDecisionVoteRejection("VOTE_NOT_RECORDED", 409, "No vote to recall.");
  }
}

export async function removeInitiativeDecisionVoteCandidate(
  identity: RequestIdentity,
  decisionId: string,
  candidateId: string,
  deps: InitiativeDecisionVoteAncestryDependencies = defaultInitiativeDecisionVoteAncestryDependencies,
  ballotModeRevision?: number,
): Promise<InitiativeDecisionVote | null> {
  const { initiative } = await resolveVoteInitiativeAncestry(decisionId, deps);
  return applyCandidateVoteRequest(
    initiative.initiativeId, decisionId, { participantId: identity.participantId },
    { kind: "remove", candidateId }, deps, ballotModeRevision,
  );
}

export async function removeVisitorInitiativeDecisionVoteCandidate(
  visitorKey: string,
  decisionId: string,
  candidateId: string,
  deps: InitiativeDecisionVoteAncestryDependencies = defaultInitiativeDecisionVoteAncestryDependencies,
  ballotModeRevision?: number,
): Promise<InitiativeDecisionVote | null> {
  const key = validateVisitorVoteKey(visitorKey);
  const { initiative } = await resolveVoteInitiativeAncestry(decisionId, deps);
  return applyCandidateVoteRequest(
    initiative.initiativeId, decisionId, { visitorKey: key },
    { kind: "remove", candidateId }, deps, ballotModeRevision,
  );
}

/** Pack 02B — durable repository is the sole aggregation authority. */
export async function computePublicChoiceBallotAggregatesForDecision(
  decisionId: string,
  initiative: Initiative,
) {
  return (await readPublicChoiceDecisionBallotResults(decisionId, initiative)).ballotAggregates;
}

export async function readPublicChoiceDecisionBallotResults(
  decisionId: string,
  initiative: Initiative,
  session?: ClientSession,
) {
  const { state, ballots: votes } = await readAtStableVotingMode(
    decisionId, initiative, () => listEffectiveVotesForDecision(decisionId), session,
  );
  const candidateIds =
    isPublicChoiceCandidateElectionBallot(state.ballotMode)
      ? (await listPublicChoiceCandidatesByInitiative(initiative.initiativeId)).map(
          (c) => c.candidateId,
        )
      : [];
  return {
    ...state,
    ballotAggregates: buildBallotAggregates({ ballotMode: state.ballotMode, votes, candidateIds }),
  };
}

// Re-export for callers that still import validate helpers from this module surface.
export { validateVotePayloadForBallotMode };
