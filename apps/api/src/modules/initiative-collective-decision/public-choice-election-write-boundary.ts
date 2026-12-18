import {
  isPublicChoiceCandidateAvailableForNewSelect,
  isPublicChoiceCandidateElectionBallot,
  resolveInitiativeLifecycleProfile,
  type Initiative,
  type InitiativeCollectiveDecision,
} from "@hu/types";
import { MongoServerError, type ClientSession } from "mongodb";

import { MONGO_COLLECTIONS } from "../../infrastructure/mongodb/mongo-collections.js";
import { isMongoConfigured } from "../../infrastructure/mongodb/mongo-config.js";
import { connectMongoClient } from "../../infrastructure/mongodb/mongo-connection.js";
import { getMongoCollection } from "../../infrastructure/mongodb/mongo-database.js";
import { acquirePublicChoiceCandidateForVote } from "../public-choice-candidate/persistence/public-choice-candidate.repository.js";
import { PUBLIC_CHOICE_CANDIDATE_BLOCKED_SELECT_MESSAGE } from "../public-choice-candidate/public-choice-candidate.service.js";

type TerminalBoundary = { status: "closed" | "cancelled"; at: string };
type ElectionWriteBoundary = {
  _id: string;
  terminal?: TerminalBoundary;
  revision: number;
};

function collection() {
  return getMongoCollection<ElectionWriteBoundary>(MONGO_COLLECTIONS.publicChoiceElectionWriteBoundaries);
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
      { $setOnInsert: { revision: 0 } },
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

/**
 * Touch the same record as close/cancel in the ballot transaction. A successful
 * terminal update therefore cannot race past an uncommitted ballot, and a
 * retried transaction checks the window again using the database clock.
 */
export async function assertCandidateBallotWritable(
  decision: InitiativeCollectiveDecision,
  session: ClientSession,
  selectedCandidateId?: string,
): Promise<void> {
  const openedAt = Date.parse(decision.openedAt ?? "");
  const closesAt = Date.parse(decision.closesAt);
  if (decision.status !== "opened" || !Number.isFinite(openedAt) || !Number.isFinite(closesAt)) {
    throw new Error("Collective decision is not open for voting.");
  }
  const result = await collection().updateOne(
    {
      _id: decision.decisionId,
      terminal: { $exists: false },
      $expr: {
        $and: [
          { $gte: ["$$NOW", new Date(openedAt)] },
          { $lt: ["$$NOW", new Date(closesAt)] },
        ],
      },
    },
    { $inc: { revision: 1 } },
    { session },
  );
  if (!result.matchedCount) {
    throw new Error("Collective decision voting window has closed.");
  }
  if (selectedCandidateId) {
    const candidate = await acquirePublicChoiceCandidateForVote(
      decision.initiativeId,
      selectedCandidateId,
      session,
    );
    if (!candidate) {
      throw new Error("Candidate is not part of this Public Choice election.");
    }
    if (!isPublicChoiceCandidateAvailableForNewSelect(candidate, { parentElectionAcceptsVotes: true })) {
      throw new Error(PUBLIC_CHOICE_CANDIDATE_BLOCKED_SELECT_MESSAGE);
    }
  }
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
