import {
  isInitiativeAdministrativelyBlocked,
  isPublicChoiceCandidateElectionBallot,
  PUBLIC_CHOICE_ELECTION_ADMIN_BLOCKED_MUTATION_MESSAGE,
  resolveInitiativeLifecycleProfile,
  resolvePublicChoiceBallotMode,
  type Initiative,
  type PublicChoiceBallotMode,
} from "@hu/types";
import type { ClientSession } from "mongodb";

import { isMongoPersistenceMode } from "../../config/production-persistence-contract.js";
import { MONGO_COLLECTIONS } from "../../infrastructure/mongodb/mongo-collections.js";
import { isMongoConfigured } from "../../infrastructure/mongodb/mongo-config.js";
import { connectMongoClient } from "../../infrastructure/mongodb/mongo-connection.js";
import { getMongoCollection } from "../../infrastructure/mongodb/mongo-database.js";
import {
  MongoTransactionUnavailableError,
  runMongoTransaction,
} from "../../infrastructure/mongodb/mongo-transaction.js";
import {
  AdministrationForbiddenError,
  AdministrationValidationError,
} from "../administration/administration.errors.js";
import { listDecisionsByInitiative } from "../initiative-collective-decision/initiative-collective-decision.store.js";
import {
  isCandidateBallotModeEditable,
  prepareCandidateBallotWrite,
  PublicChoiceBallotModeError,
  readCandidateBallotMode,
  transitionCandidateBallotMode,
  withPublicChoiceElectionWrite,
} from "../initiative-collective-decision/public-choice-election-write-boundary.js";
import type { RequestIdentity } from "./identity/request-identity.types.js";
import { readInitiativeBallotMode } from "./initiative-ballot-mode.js";
import { isInitiativeOwnedBy } from "./initiative-ownership.js";
import { applyCommittedInitiativeBallotMode, getInitiativeById } from "./initiative.store.js";

type VotingModeActor = { identity: RequestIdentity; actorUserId?: string };
type VotingModeView = {
  ballotMode: PublicChoiceBallotMode;
  ballotModeRevision: number;
  editable: boolean;
};

function initiativeCollection() {
  return getMongoCollection<Initiative & { _id: string }>(MONGO_COLLECTIONS.initiatives);
}

async function loadElection(initiativeId: string, session?: ClientSession): Promise<Initiative> {
  let initiative: Initiative | null;
  if (isMongoPersistenceMode("INITIATIVE_PERSISTENCE")) {
    await connectMongoClient();
    initiative = await initiativeCollection().findOne({ _id: initiativeId }, { session });
  } else {
    initiative = getInitiativeById(initiativeId);
  }
  if (!initiative || resolveInitiativeLifecycleProfile(initiative.lifecycleProfile) !== "PUBLIC_CHOICE") {
    throw new Error("Public Choice election not found.");
  }
  return initiative;
}

async function authorizeVotingMode(actor: VotingModeActor, initiative: Initiative): Promise<void> {
  if (isInitiativeOwnedBy(initiative, actor.identity)) {
    if (isInitiativeAdministrativelyBlocked(initiative)) {
      throw new AdministrationForbiddenError(PUBLIC_CHOICE_ELECTION_ADMIN_BLOCKED_MUTATION_MESSAGE);
    }
    return;
  }
  if (!actor.actorUserId) {
    throw new AdministrationForbiddenError("You do not have access to this initiative.");
  }
  const { assertEditorMayMutatePublicChoiceElection } = await import(
    "../editor-grants/editor-panel.service.js"
  );
  await assertEditorMayMutatePublicChoiceElection({
    actorUserId: actor.actorUserId,
    initiativeId: initiative.initiativeId,
    initiative,
  });
}

function isActivePublishedElection(initiative: Initiative): boolean {
  return (
    (initiative.lifecyclePhase === "published" || initiative.lifecyclePhase === "projected") &&
    initiative.visibility.policy === "public" &&
    initiative.status !== "archived" &&
    !initiative.metadata.publicChoiceResultsExpiredAt?.trim()
  );
}

function findElectionDecision(initiativeId: string) {
  const decisions = listDecisionsByInitiative(initiativeId);
  // Match the decision used by existing Public Choice voting and close paths.
  return decisions.find((decision) => decision.status === "opened") ??
    decisions.sort((left, right) => right.sequenceNumber - left.sequenceNumber)[0];
}

export async function getInitiativeVotingMode(
  actor: VotingModeActor,
  initiativeId: string,
): Promise<VotingModeView> {
  const initiative = await loadElection(initiativeId);
  await authorizeVotingMode(actor, initiative);

  const fallbackMode = resolvePublicChoiceBallotMode(initiative.metadata.ballotMode);
  const decision = findElectionDecision(initiativeId);
  const state = decision
    ? await readCandidateBallotMode(decision.decisionId, fallbackMode)
    : { ballotMode: fallbackMode, ballotModeRevision: 0 };
  const editable = isActivePublishedElection(initiative) &&
    isPublicChoiceCandidateElectionBallot(state.ballotMode) &&
    !!decision &&
    await isCandidateBallotModeEditable(decision);
  return { ...state, editable };
}

export async function updateInitiativeVotingMode(
  actor: VotingModeActor,
  initiativeId: string,
  body: unknown,
): Promise<VotingModeView> {
  return withPublicChoiceElectionWrite(initiativeId, async () => {
    const election = await loadElection(initiativeId);
    await authorizeVotingMode(actor, election);

    const input = (body ?? {}) as Record<string, unknown>;
    if (input.confirmed !== true) {
      throw new PublicChoiceBallotModeError("PUBLIC_CHOICE_BALLOT_MODE_CONFIRMATION_REQUIRED");
    }
    const ballotMode = readInitiativeBallotMode(input.ballotMode, { isPublicChoice: true });
    if (!ballotMode) {
      throw new AdministrationValidationError("ballotMode is required.");
    }
    const { expectedBallotModeRevision } = input;
    if (typeof expectedBallotModeRevision !== "number" ||
      !Number.isSafeInteger(expectedBallotModeRevision) || expectedBallotModeRevision < 0) {
      throw new AdministrationValidationError("expectedBallotModeRevision must be a non-negative integer.");
    }
    const decision = findElectionDecision(initiativeId);
    if (!isActivePublishedElection(election) || decision?.status !== "opened" ||
      !isPublicChoiceCandidateElectionBallot(election.metadata.ballotMode)) {
      throw new PublicChoiceBallotModeError("PUBLIC_CHOICE_BALLOT_MODE_CLOSED");
    }
    if (!isMongoConfigured()) throw new MongoTransactionUnavailableError();

    await prepareCandidateBallotWrite(decision);
    const state = await runMongoTransaction(async (session) => {
      // Revalidate the persisted lifecycle, block, and ownership/scope on each
      // transaction attempt. A concurrent initiative update conflicts with the
      // targeted metadata write and causes Mongo to retry these checks.
      const current = await loadElection(initiativeId, session);
      await authorizeVotingMode(actor, current);
      if (!isActivePublishedElection(current) ||
        !isPublicChoiceCandidateElectionBallot(current.metadata.ballotMode)) {
        throw new PublicChoiceBallotModeError("PUBLIC_CHOICE_BALLOT_MODE_CLOSED");
      }

      const next = await transitionCandidateBallotMode({
        decision,
        fallbackMode: resolvePublicChoiceBallotMode(current.metadata.ballotMode),
        ballotMode,
        expectedBallotModeRevision,
        session,
      });
      if (next.ballotModeRevision !== expectedBallotModeRevision) {
        // Mirror any durable Initiative record without upserting it. In local
        // file/memory mode the marker is still authoritative if there's no
        // matching Mongo Initiative.
        const mirrored = await initiativeCollection().updateOne(
          {
            _id: initiativeId,
            lifecycleProfile: "PUBLIC_CHOICE",
            lifecyclePhase: { $in: ["published", "projected"] },
          },
          { $set: {
            "metadata.ballotMode": next.ballotMode,
            "metadata.ballotModeRevision": next.ballotModeRevision,
          } },
          { session },
        );
        if (!mirrored.matchedCount && isMongoPersistenceMode("INITIATIVE_PERSISTENCE")) {
          throw new PublicChoiceBallotModeError("PUBLIC_CHOICE_BALLOT_MODE_CLOSED");
        }
      }
      return next;
    });

    applyCommittedInitiativeBallotMode(initiativeId, state);
    return { ...state, editable: true };
  });
}
