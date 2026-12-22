import {
  isPublicChoiceCandidateAvailableForNewSelect,
  isPublicChoiceCandidateElectionBallot,
  resolveInitiativeLifecycleProfile,
  type Initiative,
  type InitiativeCollectiveDecision,
  type PublicChoiceBallotMode,
} from "@hu/types";
import {
  MongoNetworkError,
  MongoNotConnectedError,
  MongoServerError,
  MongoServerSelectionError,
  MongoTopologyClosedError,
  type ClientSession,
  type Filter,
} from "mongodb";

import { MONGO_COLLECTIONS } from "../../infrastructure/mongodb/mongo-collections.js";
import { isMongoConfigured } from "../../infrastructure/mongodb/mongo-config.js";
import { connectMongoClient } from "../../infrastructure/mongodb/mongo-connection.js";
import { getMongoCollection, getMongoDatabase } from "../../infrastructure/mongodb/mongo-database.js";
import { InitiativeDecisionVoteRejection } from "../initiative-decision-vote/initiative-decision-vote.errors.js";
import { acquirePublicChoiceCandidateForVote } from "../public-choice-candidate/persistence/public-choice-candidate.repository.js";
import { PUBLIC_CHOICE_CANDIDATE_BLOCKED_SELECT_MESSAGE } from "../public-choice-candidate/public-choice-candidate.service.js";

type CandidateBallotMode = Exclude<PublicChoiceBallotMode, "SUPPORT_OPPOSE">;
type BallotModeState = { ballotMode: PublicChoiceBallotMode; ballotModeRevision: number };
type ExpectedBallotMode = { ballotMode: PublicChoiceBallotMode; ballotModeRevision?: number };
type TerminalBoundary = { status: "closed" | "cancelled"; at: string };
type ElectionWriteBoundary = {
  _id: string;
  terminal?: TerminalBoundary;
  revision: number;
  ballotMode?: CandidateBallotMode;
  ballotModeRevision?: number;
};

const MODE_ERROR_MESSAGES = {
  PUBLIC_CHOICE_BALLOT_MODE_STALE: "Voting mode has changed. Reload the election and try again.",
  PUBLIC_CHOICE_BALLOT_MODE_CLOSED: "Voting mode can only be changed during an open candidate election.",
  PUBLIC_CHOICE_BALLOT_MODE_CONFLICT: "Voting mode cannot be changed while any ballot supports multiple candidates.",
  PUBLIC_CHOICE_BALLOT_MODE_CONFIRMATION_REQUIRED: "Confirm the voting mode change before continuing.",
} as const;

export class PublicChoiceBallotModeError extends Error {
  constructor(readonly code: keyof typeof MODE_ERROR_MESSAGES) {
    super(MODE_ERROR_MESSAGES[code]);
    this.name = "PublicChoiceBallotModeError";
  }

  get status(): 400 | 409 {
    return this.code === "PUBLIC_CHOICE_BALLOT_MODE_CONFIRMATION_REQUIRED" ? 400 : 409;
  }
}

export class PublicChoiceBallotModeStaleError extends PublicChoiceBallotModeError {
  constructor() {
    super("PUBLIC_CHOICE_BALLOT_MODE_STALE");
    this.name = "PublicChoiceBallotModeStaleError";
  }
}

function collection() {
  return getMongoCollection<ElectionWriteBoundary>(MONGO_COLLECTIONS.publicChoiceElectionWriteBoundaries);
}

function modeState(marker: ElectionWriteBoundary | null, fallbackMode: PublicChoiceBallotMode): BallotModeState {
  return {
    ballotMode: marker?.ballotMode ?? fallbackMode,
    ballotModeRevision: marker?.ballotModeRevision ?? 0,
  };
}

function isMongoUnavailable(error: unknown): boolean {
  return error instanceof MongoNetworkError ||
    error instanceof MongoNotConnectedError ||
    error instanceof MongoServerSelectionError ||
    error instanceof MongoTopologyClosedError;
}

export async function readCandidateBallotMode(
  decisionId: string,
  fallbackMode: PublicChoiceBallotMode,
  session?: ClientSession,
): Promise<BallotModeState> {
  if (!session && !isMongoConfigured()) return modeState(null, fallbackMode);
  try {
    await connectMongoClient();
    return modeState(await collection().findOne({ _id: decisionId }, { session }), fallbackMode);
  } catch (error) {
    // Display paths preserve legacy availability; transactional checks must
    // never fall back to a possibly stale mode when Mongo is unavailable.
    if (!session && isMongoUnavailable(error)) return modeState(null, fallbackMode);
    throw error;
  }
}

/**
 * Coordinates initiative and candidate checks with in-process administrative
 * changes. The Mongo fence below, not this queue, is the voting cutoff.
 */
const pendingWrites = new Map<string, Promise<void>>();

export function withCandidateElectionWrite<T>(
  initiative: Initiative,
  operation: () => Promise<T>,
): Promise<T> {
  if (
    resolveInitiativeLifecycleProfile(initiative.lifecycleProfile) === "PUBLIC_CHOICE" &&
    isPublicChoiceCandidateElectionBallot(initiative.metadata.ballotMode)
  ) {
    return withPublicChoiceElectionWrite(initiative.initiativeId, operation);
  }
  return operation();
}

export async function withPublicChoiceElectionWrite<T>(
  initiativeId: string,
  operation: () => Promise<T>,
): Promise<T> {
  const previous = pendingWrites.get(initiativeId);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  pendingWrites.set(initiativeId, pending);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (pendingWrites.get(initiativeId) === pending) {
      pendingWrites.delete(initiativeId);
    }
  }
}

/** Create the fence outside the transaction; never reset an existing fence. */
export async function prepareCandidateBallotWrite(
  decision: InitiativeCollectiveDecision,
): Promise<void> {
  await connectMongoClient();
  try {
    await collection().updateOne(
      { _id: decision.decisionId },
      { $setOnInsert: { revision: 0, ballotModeRevision: 0 } },
      { upsert: true },
    );
  } catch (error) {
    // Two processes may upsert the first marker simultaneously.
    if (!(error instanceof MongoServerError && error.code === 11000)) {
      throw error;
    }
    if (!(await collection().findOne({ _id: decision.decisionId }))) {
      throw error;
    }
  }
}

function votingWindow(decision: InitiativeCollectiveDecision): { openedAt: Date; closesAt: Date } | null {
  const openedAt = Date.parse(decision.openedAt ?? "");
  const closesAt = Date.parse(decision.closesAt);
  if (decision.status !== "opened" || !Number.isFinite(openedAt) || !Number.isFinite(closesAt)) {
    return null;
  }
  return { openedAt: new Date(openedAt), closesAt: new Date(closesAt) };
}

function openBoundaryFilter(
  decisionId: string,
  { openedAt, closesAt }: NonNullable<ReturnType<typeof votingWindow>>,
): Filter<ElectionWriteBoundary> {
  return {
    _id: decisionId,
    terminal: { $exists: false },
    $expr: {
      $and: [
        { $gte: ["$$NOW", openedAt] },
        { $lt: ["$$NOW", closesAt] },
      ],
    },
  };
}

export async function isCandidateBallotModeEditable(decision: InitiativeCollectiveDecision): Promise<boolean> {
  const window = votingWindow(decision);
  if (!window || !isMongoConfigured()) return false;
  try {
    await connectMongoClient();
    const marker = await collection().findOne({ _id: decision.decisionId });
    if (marker) {
      return !!(await collection().findOne(openBoundaryFilter(decision.decisionId, window)));
    }

    // An election can be open before its first vote has created the marker.
    // GET must not upsert a fence or use the API host's clock in this case.
    const { localTime } = await getMongoDatabase().command({ hello: 1 });
    return localTime instanceof Date && localTime >= window.openedAt && localTime < window.closesAt;
  } catch (error) {
    if (isMongoUnavailable(error)) return false;
    throw error;
  }
}

function expectedModeFilter(expected?: ExpectedBallotMode): Filter<ElectionWriteBoundary> {
  const revision = expected?.ballotModeRevision ?? 0;
  const mode = expected?.ballotMode;
  const missingMode = { ballotMode: { $exists: false } };
  return {
    $and: [
      revision === 0
        ? { $or: [{ ballotModeRevision: 0 }, { ballotModeRevision: { $exists: false } }] }
        : { ballotModeRevision: revision },
      mode === "SUPPORT_OPPOSE"
        ? { ballotMode: { $in: [] } }
        : mode === undefined
          ? missingMode
          : revision === 0
            ? { $or: [{ ballotMode: mode }, missingMode] }
            : { ballotMode: mode },
    ],
  };
}

async function touchOpenBallotBoundary(
  open: Filter<ElectionWriteBoundary>,
  session: ClientSession,
  expected?: ExpectedBallotMode,
): Promise<boolean> {
  const result = await collection().updateOne(
    { ...open, ...expectedModeFilter(expected) },
    { $inc: { revision: 1 } },
    { session },
  );
  if (result.matchedCount) return true;
  if (await collection().findOne(open, { session })) {
    throw new PublicChoiceBallotModeStaleError();
  }
  return false;
}

/**
 * Touch the same record as close/cancel in the ballot transaction. A successful
 * terminal update therefore cannot race past an uncommitted ballot, and a
 * retried transaction checks the window again using the database clock.
 */
export async function assertCandidateBallotWritable(
  decision: InitiativeCollectiveDecision,
  session: ClientSession,
  selectedCandidateId?: string,
  expected?: ExpectedBallotMode,
): Promise<void> {
  const window = votingWindow(decision);
  if (!window) {
    throw new InitiativeDecisionVoteRejection("VOTE_NOT_OPEN", 409, "Collective decision is not open for voting.");
  }
  if (!(await touchOpenBallotBoundary(openBoundaryFilter(decision.decisionId, window), session, expected))) {
    throw new InitiativeDecisionVoteRejection("VOTE_WINDOW_CLOSED", 409, "Collective decision voting window has closed.");
  }
  if (selectedCandidateId) {
    const candidate = await acquirePublicChoiceCandidateForVote(
      decision.initiativeId,
      selectedCandidateId,
      session,
    );
    if (!candidate) {
      throw new InitiativeDecisionVoteRejection("VOTE_CANDIDATE_UNAVAILABLE", 400, "Candidate is not part of this Public Choice election.");
    }
    if (!isPublicChoiceCandidateAvailableForNewSelect(candidate, { parentElectionAcceptsVotes: true })) {
      throw new InitiativeDecisionVoteRejection("VOTE_CANDIDATE_UNAVAILABLE", 403, PUBLIC_CHOICE_CANDIDATE_BLOCKED_SELECT_MESSAGE);
    }
  }
}

export async function transitionCandidateBallotMode(input: {
  decision: InitiativeCollectiveDecision;
  fallbackMode: PublicChoiceBallotMode;
  ballotMode: CandidateBallotMode;
  expectedBallotModeRevision: number;
  session: ClientSession;
}): Promise<BallotModeState> {
  const { decision, fallbackMode, ballotMode, session, expectedBallotModeRevision } = input;
  if (!session.inTransaction()) {
    throw new Error("A MongoDB transaction is required to change the Public Choice voting mode.");
  }
  const window = votingWindow(decision);
  if (!window) throw new PublicChoiceBallotModeError("PUBLIC_CHOICE_BALLOT_MODE_CLOSED");

  const open = openBoundaryFilter(decision.decisionId, window);
  const current = await readCandidateBallotMode(decision.decisionId, fallbackMode, session);
  if (!isPublicChoiceCandidateElectionBallot(current.ballotMode)) {
    throw new PublicChoiceBallotModeError("PUBLIC_CHOICE_BALLOT_MODE_CLOSED");
  }
  if (!(await touchOpenBallotBoundary(open, session, {
    ballotMode: current.ballotMode,
    ballotModeRevision: expectedBallotModeRevision,
  }))) {
    throw new PublicChoiceBallotModeError("PUBLIC_CHOICE_BALLOT_MODE_CLOSED");
  }
  if (current.ballotMode === ballotMode) return current;

  // Only current/effective votes count, not history, recall remnants, or
  // candidate availability. The marker is already locked in this transaction.
  if (ballotMode === "SELECT_ONE_CANDIDATE" && await getMongoCollection(
    MONGO_COLLECTIONS.initiativeDecisionVotes,
  ).findOne({
    decisionId: decision.decisionId,
    choice: "candidate",
    $expr: {
      $cond: [
        { $isArray: "$candidateIds" },
        { $gt: [{ $size: { $setUnion: ["$candidateIds", []] } }, 1] },
        false,
      ],
    },
  }, { session, projection: { _id: 1 } })) {
    throw new PublicChoiceBallotModeError("PUBLIC_CHOICE_BALLOT_MODE_CONFLICT");
  }

  const ballotModeRevision = current.ballotModeRevision + 1;
  const result = await collection().updateOne(
    open,
    { $set: { ballotMode, ballotModeRevision } },
    { session },
  );
  if (!result.matchedCount) {
    throw new PublicChoiceBallotModeError("PUBLIC_CHOICE_BALLOT_MODE_CLOSED");
  }
  return { ballotMode, ballotModeRevision };
}

/**
 * Establish the terminal cutoff before updating the existing decision
 * snapshot. Retain the winning transition for safe retries after interruption.
 * The marker contains no participant, ballot, or selection data.
 */
export async function terminateCandidateVoting(
  decision: InitiativeCollectiveDecision,
  requested: TerminalBoundary,
  useDatabaseTime = false,
): Promise<TerminalBoundary> {
  if (!isMongoConfigured()) {
    return requested;
  }
  await prepareCandidateBallotWrite(decision);
  const terminal = useDatabaseTime
    ? {
        status: { $literal: requested.status },
        at: { $dateToString: { date: "$$NOW" } },
      }
    : { $literal: requested };
  const boundary = await collection().findOneAndUpdate(
    { _id: decision.decisionId },
    [{ $set: { terminal: { $ifNull: ["$terminal", terminal] } } }],
    { returnDocument: "after", writeConcern: { w: "majority" } },
  );
  if (!boundary?.terminal) {
    throw new Error("Could not establish the collective decision voting cutoff.");
  }
  return boundary.terminal;
}
