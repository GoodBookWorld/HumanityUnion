import type {
  InitiativeDecisionVote,
  InitiativeDecisionVoteChoiceExtended,
  InitiativeDecisionVoteHistoryEntry,
  PublicChoiceVoterCategory,
} from "@hu/types";
import { assertDecisionVoteVoterIdentity } from "@hu/types";
import type { ClientSession } from "mongodb";

import { runMongoTransaction } from "../../infrastructure/mongodb/mongo-transaction.js";
import { enqueueDomainEvent } from "../../infrastructure/outbox/outbox.repository.js";
import { createInitiativeDecisionVoteCastEvent } from "./initiative-decision-vote-cast.event.js";
import { createInitiativeDecisionVoteChangedEvent } from "./initiative-decision-vote-changed.event.js";
import {
  projectCurrentCandidateBallot,
  resolveCandidateBallotTransition,
  type CandidateBallotMutation,
  type MultipleChoiceBallotMutation,
} from "./initiative-decision-vote-selection.js";
import {
  InitiativeDecisionVoteConcurrencyConflictError,
  InitiativeDecisionVoteEventInvariantConflictError,
  InitiativeDecisionVoteRejection,
} from "./initiative-decision-vote.errors.js";
import { buildInitiativeDecisionVoteHistoryIdForVoter } from "./persistence/initiative-decision-vote-history.mongo-document.js";
import {
  buildInitiativeDecisionVoteIdForVoter,
  toVoteResponse,
  type InitiativeDecisionVoteMongoRecord,
} from "./persistence/initiative-decision-vote.mongo-document.js";
import {
  deleteInitiativeDecisionVoteHistoryByVoteIdForTests,
  deleteInitiativeDecisionVotesByParticipantIdForTests,
  findInitiativeDecisionVoteByDecisionAndParticipant,
  findInitiativeDecisionVoteByDecisionAndVisitor,
  findInitiativeDecisionVoteById,
  insertInitiativeDecisionVote,
  insertInitiativeDecisionVoteHistory,
  isDuplicateInitiativeDecisionVoteError,
  isRetryableInitiativeDecisionVoteWriteError,
  listAllInitiativeDecisionVoteHistory,
  listAllInitiativeDecisionVotes,
  listInitiativeDecisionVoteHistoryByDecision,
  listInitiativeDecisionVoteHistoryByParticipant,
  listInitiativeDecisionVoteHistoryIdsByVoteId,
  listInitiativeDecisionVotesByDecision,
  listInitiativeDecisionVotesByParticipant,
  updateInitiativeDecisionVoteChoice,
  deleteInitiativeDecisionVoteById,
  deleteInitiativeDecisionVotesAndHistoryForDecision,
  type RepositorySessionOptions,
} from "./persistence/initiative-decision-vote.repository.js";

/**
 * Recovery Task 32 Part 13 — a duplicate-key error hitting the outbox's
 * `eventId` unique index or the history collection's `historyId` unique
 * index, while a Vote mutation is otherwise new, is never a legitimate
 * concurrency race: `voteId` uniqueness (first cast) and the
 * version-guarded `updateInitiativeDecisionVoteChoice` (changed choice)
 * already guarantee that only the single winning attempt of any real race
 * ever reaches the history/event insert in the first place. Reaching this
 * duplicate-key shape therefore means a pre-existing colliding document was
 * already present (deliberate fault injection, or a genuine data-integrity
 * bug) — retrying would only reproduce the identical failure, so this is
 * classified as a non-retryable invariant conflict instead of being handed
 * to `isRetryableInitiativeDecisionVoteWriteError`. Vote's own natural-key/
 * voteId duplicate indexes are deliberately NOT included here — those
 * remain retryable exactly as established by Recovery Task 31.
 */
const NON_RETRYABLE_EVENT_INVARIANT_DUPLICATE_INDEX_NAMES = [
  "outbox_event_id_unique",
  "initiative_decision_vote_history_history_id_unique",
];

function isNonRetryableEventInvariantDuplicateError(error: unknown): boolean {
  if (!isDuplicateInitiativeDecisionVoteError(error)) {
    return false;
  }

  const withDetails = error as {
    keyPattern?: Record<string, unknown>;
    message?: string;
    errmsg?: string;
  };
  const text = withDetails.message ?? withDetails.errmsg ?? "";

  if (
    NON_RETRYABLE_EVENT_INVARIANT_DUPLICATE_INDEX_NAMES.some((indexName) => text.includes(indexName))
  ) {
    return true;
  }

  if (
    withDetails.keyPattern &&
    ("eventId" in withDetails.keyPattern || "historyId" in withDetails.keyPattern)
  ) {
    return true;
  }

  return false;
}

/**
 * Recovery Task 31 — this module is now a thin facade over the dedicated,
 * transaction-capable Mongo repository (`persistence/*.repository.ts`),
 * preserving the exported function names the service/routes/aggregates/
 * platform-statistics call sites already depend on, but every function is
 * now `async`. Cast/change and multi-ballot mutations are transactional;
 * legacy whole recall is a single-document delete.
 *
 * There is no more module-level in-memory Map, no file/snapshot adapter,
 * and no fire-and-forget Mongo mirror (Part 15): Mongo is the only
 * authoritative persistence for Initiative Decision Votes.
 */

const MAX_CONCURRENT_MUTATION_ATTEMPTS = 5;

export interface CastOrChangeInitiativeDecisionVoteInput {
  decisionId: string;
  initiativeId: string;
  /** XOR with visitorKey — STANDARD and PUBLIC_CHOICE Participant/Member. */
  participantId?: string;
  /** XOR with participantId — PUBLIC_CHOICE Visitor only. */
  visitorKey?: string;
  choice: InitiativeDecisionVoteChoiceExtended;
  candidateId?: string;
  voterCategory?: PublicChoiceVoterCategory;
  transparencyCohort: InitiativeDecisionVote["transparencyCohort"];
  /** Candidate elections share the durable terminal fence with Multiple Choice. */
  assertWritable?: (session: ClientSession, selectedCandidateId?: string) => Promise<void>;
}

function ballotEquals(
  left: { choice: string; candidateId?: string },
  right: { choice: string; candidateId?: string },
): boolean {
  return (
    left.choice === right.choice &&
    (left.candidateId ?? undefined) === (right.candidateId ?? undefined)
  );
}

async function findExistingVoteForVoter(
  input: { decisionId: string; participantId?: string; visitorKey?: string },
  options?: RepositorySessionOptions,
): Promise<InitiativeDecisionVoteMongoRecord | null> {
  if (input.participantId) {
    return findInitiativeDecisionVoteByDecisionAndParticipant(
      input.decisionId,
      input.participantId,
      options,
    );
  }

  if (input.visitorKey) {
    return findInitiativeDecisionVoteByDecisionAndVisitor(input.decisionId, input.visitorKey, options);
  }

  return null;
}

/**
 * Fix 07A — after Recall the active vote document is deleted but history remains.
 * A later Select must allocate the next history/event version instead of colliding on `:1`.
 */
async function resolveNextVoteVersionForNewCast(
  voteId: string,
  options?: RepositorySessionOptions,
): Promise<number> {
  const historyIds = await listInitiativeDecisionVoteHistoryIdsByVoteId(voteId, options);
  let maxVersion = 0;
  for (const historyId of historyIds) {
    const match = /:(\d+)$/.exec(historyId);
    if (match) {
      maxVersion = Math.max(maxVersion, Number(match[1]));
    }
  }

  return maxVersion + 1;
}

/**
 * Legacy ternary and single-candidate cast/change.
 * Supports participant XOR visitor on one Mongo Decision Vote collection.
 */
export async function castOrChangeInitiativeDecisionVote(
  input: CastOrChangeInitiativeDecisionVoteInput,
): Promise<InitiativeDecisionVote> {
  assertDecisionVoteVoterIdentity(input);
  const voteId = buildInitiativeDecisionVoteIdForVoter(input);
  const nextCandidateId = input.choice === "candidate" ? input.candidateId : undefined;

  for (let attempt = 0; attempt < MAX_CONCURRENT_MUTATION_ATTEMPTS; attempt += 1) {
    const existing = await findExistingVoteForVoter(input);

    if (existing) {
      if (ballotEquals(existing, { choice: input.choice, candidateId: nextCandidateId })) {
        if (input.assertWritable) {
          await runMongoTransaction(async (session) => {
            await input.assertWritable?.(session, nextCandidateId);
            return true;
          });
        }
        return toVoteResponse(existing);
      }

      const timestamp = new Date().toISOString();
      const newVersion = existing.version + 1;

      const changedEvent = createInitiativeDecisionVoteChangedEvent({
        voteId: existing.voteId,
        decisionId: input.decisionId,
        participantId: input.participantId,
        initiativeId: existing.initiativeId,
        previousChoice: existing.choice,
        newChoice: input.choice,
        previousCandidateId: existing.candidateId,
        newCandidateId: nextCandidateId,
        changedAt: timestamp,
        previousVoteVersion: existing.version,
        newVoteVersion: newVersion,
      });

      try {
        const updated = await runMongoTransaction(async (session) => {
          await input.assertWritable?.(session, nextCandidateId);
          const result = await updateInitiativeDecisionVoteChoice(
            {
              voteId: existing.voteId,
              expectedVersion: existing.version,
              choice: input.choice,
              candidateId: nextCandidateId ?? null,
              voterCategory: input.voterCategory,
              transparencyCohort: input.transparencyCohort,
              updatedAt: timestamp,
            },
            { session },
          );

          if (!result) {
            throw new InitiativeDecisionVoteConcurrencyConflictError();
          }

          await insertInitiativeDecisionVoteHistory(
            {
              historyId: buildInitiativeDecisionVoteHistoryIdForVoter({
                decisionId: input.decisionId,
                participantId: input.participantId,
                visitorKey: input.visitorKey,
                newVersion,
              }),
              voteId: existing.voteId,
              decisionId: input.decisionId,
              participantId: input.participantId,
              visitorKey: input.visitorKey,
              previousChoice: existing.choice,
              previousCandidateId: existing.candidateId,
              newChoice: input.choice,
              newCandidateId: nextCandidateId,
              changedAt: timestamp,
              transparencyCohort: input.transparencyCohort,
              voterCategory: input.voterCategory,
            },
            { session },
          );

          await enqueueDomainEvent(changedEvent, { session });

          return result;
        });

        return toVoteResponse(updated);
      } catch (error) {
        if (isNonRetryableEventInvariantDuplicateError(error)) {
          throw new InitiativeDecisionVoteEventInvariantConflictError(
            "Initiative Decision Vote change committed a duplicate history/event identity that must not be silently retried.",
            error,
          );
        }

        if (
          error instanceof InitiativeDecisionVoteConcurrencyConflictError ||
          isRetryableInitiativeDecisionVoteWriteError(error)
        ) {
          continue;
        }

        throw error;
      }
    }

    const timestamp = new Date().toISOString();
    const initialVersion = await resolveNextVoteVersionForNewCast(voteId);
    const vote: InitiativeDecisionVoteMongoRecord = {
      voteId,
      decisionId: input.decisionId,
      initiativeId: input.initiativeId,
      participantId: input.participantId,
      visitorKey: input.visitorKey,
      choice: input.choice,
      candidateId: nextCandidateId,
      voterCategory: input.voterCategory,
      transparencyCohort: input.transparencyCohort,
      castAt: timestamp,
      updatedAt: timestamp,
      version: initialVersion,
    };

    const castEvent = createInitiativeDecisionVoteCastEvent({
      voteId,
      decisionId: input.decisionId,
      participantId: input.participantId,
      initiativeId: input.initiativeId,
      choice: input.choice,
      candidateId: nextCandidateId,
      votedAt: timestamp,
      voteVersion: initialVersion,
    });

    try {
      await runMongoTransaction(async (session) => {
        await input.assertWritable?.(session, nextCandidateId);
        await insertInitiativeDecisionVote(vote, { session });
        await insertInitiativeDecisionVoteHistory(
          {
            historyId: buildInitiativeDecisionVoteHistoryIdForVoter({
              decisionId: input.decisionId,
              participantId: input.participantId,
              visitorKey: input.visitorKey,
              newVersion: initialVersion,
            }),
            voteId,
            decisionId: input.decisionId,
            participantId: input.participantId,
            visitorKey: input.visitorKey,
            newChoice: input.choice,
            newCandidateId: nextCandidateId,
            changedAt: timestamp,
            transparencyCohort: input.transparencyCohort,
            voterCategory: input.voterCategory,
          },
          { session },
        );

        await enqueueDomainEvent(castEvent, { session });

        return true;
      });

      return toVoteResponse(vote);
    } catch (error) {
      if (isNonRetryableEventInvariantDuplicateError(error)) {
        throw new InitiativeDecisionVoteEventInvariantConflictError(
          "Initiative Decision Vote first cast committed a duplicate history/event identity that must not be silently retried.",
          error,
        );
      }

      if (isRetryableInitiativeDecisionVoteWriteError(error)) {
        continue;
      }

      throw error;
    }
  }

  throw new InitiativeDecisionVoteConcurrencyConflictError(
    "Vote could not be recorded after repeated concurrent updates. Please try again.",
  );
}

interface MutateCandidateBallotInput
  extends Omit<CastOrChangeInitiativeDecisionVoteInput, "choice" | "candidateId"> {
  assertWritable: (session: ClientSession, selectedCandidateId?: string) => Promise<void>;
}

type CandidateBallotWriteInput = MutateCandidateBallotInput & (
  | { ballotMode: "SELECT_ONE_CANDIDATE"; mutation: Exclude<CandidateBallotMutation, { kind: "add" | "remove" }> }
  | { ballotMode: "SELECT_MULTIPLE_CANDIDATES"; mutation: MultipleChoiceBallotMutation }
);

export function mutateMultipleChoiceBallot(
  input: MutateCandidateBallotInput & { mutation: MultipleChoiceBallotMutation },
): Promise<InitiativeDecisionVote | null> {
  return mutateCandidateBallot({ ...input, ballotMode: "SELECT_MULTIPLE_CANDIDATES" });
}

/**
 * Apply the operation to the authoritative ballot inside the transaction.
 * Both the driver's callback retries and our explicit conflict retries
 * re-read the ballot and assert the same client mode/revision before deciding
 * whether a change is needed. Idempotent votes still pass through the fence.
 */
export async function mutateCandidateBallot(
  input: CandidateBallotWriteInput,
): Promise<InitiativeDecisionVote | null> {
  assertDecisionVoteVoterIdentity(input);
  const { decisionId, initiativeId, participantId, visitorKey, ballotMode, mutation } = input;
  const voteId = buildInitiativeDecisionVoteIdForVoter(input);

  for (let attempt = 0; attempt < MAX_CONCURRENT_MUTATION_ATTEMPTS; attempt += 1) {
    try {
      return await runMongoTransaction(async (session) => {
        const options = { session };
        const existing = await findExistingVoteForVoter(input, options);
        const transition = resolveCandidateBallotTransition(existing, mutation);
        await input.assertWritable(
          session,
          mutation.kind === "select" || (mutation.kind === "add" && transition.kind === "write")
            ? mutation.candidateId
            : undefined,
        );
        if (transition.kind === "unchanged") {
          if (ballotMode === "SELECT_ONE_CANDIDATE" && mutation.kind === "recall") {
            throw new InitiativeDecisionVoteRejection("VOTE_NOT_RECORDED", 409, "No vote to recall.");
          }
          return existing ? projectCurrentCandidateBallot(toVoteResponse(existing), ballotMode) : null;
        }

        const timestamp = new Date().toISOString();
        const voterCategory = input.voterCategory ?? existing?.voterCategory;
        const transparencyCohort = input.transparencyCohort;
        const next = transition.kind === "write" ? transition.ballot : null;
        const nextSelections = next?.choice === "candidate" ? next.candidateIds : undefined;
        const nextCandidateId = ballotMode === "SELECT_ONE_CANDIDATE" ? nextSelections?.[0] : undefined;
        const nextCandidateIds = ballotMode === "SELECT_MULTIPLE_CANDIDATES" ? nextSelections : undefined;
        const nextVersion = existing
          ? existing.version + 1
          : await resolveNextVoteVersionForNewCast(voteId, options);
        let updated: InitiativeDecisionVoteMongoRecord | null;

        if (next && existing) {
          updated = await updateInitiativeDecisionVoteChoice({
            voteId,
            expectedVersion: existing.version,
            choice: next.choice,
            candidateId: nextCandidateId,
            candidateIds: nextCandidateIds,
            voterCategory,
            transparencyCohort,
            updatedAt: timestamp,
          }, options);
          if (!updated) {
            throw new InitiativeDecisionVoteConcurrencyConflictError();
          }
        } else if (next) {
          updated = {
            voteId, decisionId, initiativeId, participantId, visitorKey,
            choice: next.choice,
            candidateId: nextCandidateId,
            candidateIds: nextCandidateIds,
            voterCategory,
            transparencyCohort,
            castAt: timestamp,
            updatedAt: timestamp,
            version: nextVersion,
          };
          await insertInitiativeDecisionVote(updated, options);
        } else {
          if (!existing || !(await deleteInitiativeDecisionVoteById(voteId, {
            session,
            expectedVersion: existing.version,
          }))) {
            throw new InitiativeDecisionVoteConcurrencyConflictError();
          }
          // Whole recall follows the legacy contract: keep prior history
          // unchanged. Candidate withdrawal is otherwise a versioned change.
          if (mutation.kind === "recall") {
            return null;
          }
          updated = null;
        }

        await insertInitiativeDecisionVoteHistory({
          historyId: buildInitiativeDecisionVoteHistoryIdForVoter({ ...input, newVersion: nextVersion }),
          voteId, decisionId, participantId, visitorKey,
          previousChoice: existing?.choice,
          previousCandidateId: existing?.candidateId,
          previousCandidateIds: existing?.candidateIds,
          newChoice: next?.choice ?? null,
          newCandidateId: nextCandidateId,
          newCandidateIds: nextCandidateIds,
          changedAt: timestamp,
          voterCategory,
          transparencyCohort,
        }, options);

        const event = existing
          ? createInitiativeDecisionVoteChangedEvent({
              voteId, decisionId, participantId, initiativeId,
              previousChoice: existing.choice,
              previousCandidateId: existing.candidateId,
              previousCandidateIds: existing.candidateIds,
              newChoice: next?.choice ?? null,
              newCandidateId: nextCandidateId,
              newCandidateIds: nextCandidateIds,
              changedAt: timestamp,
              previousVoteVersion: existing.version,
              newVoteVersion: nextVersion,
            })
          : createInitiativeDecisionVoteCastEvent({
              voteId, decisionId, participantId, initiativeId,
              choice: updated!.choice,
              candidateId: nextCandidateId,
              candidateIds: nextCandidateIds,
              votedAt: timestamp,
              voteVersion: nextVersion,
            });
        await enqueueDomainEvent(event, options);
        return updated ? toVoteResponse(updated) : null;
      });
    } catch (error) {
      if (isNonRetryableEventInvariantDuplicateError(error)) {
        throw new InitiativeDecisionVoteEventInvariantConflictError(
          "Initiative Decision Vote change found a duplicate history/event identity that must not be silently retried.",
          error,
        );
      }
      if (
        error instanceof InitiativeDecisionVoteConcurrencyConflictError ||
        isRetryableInitiativeDecisionVoteWriteError(error)
      ) {
        continue;
      }
      throw error;
    }
  }

  throw new InitiativeDecisionVoteConcurrencyConflictError(
    "Vote could not be recorded after repeated concurrent updates. Please try again.",
  );
}

export async function getVoteById(voteId: string): Promise<InitiativeDecisionVote | null> {
  const record = await findInitiativeDecisionVoteById(voteId);

  return record ? toVoteResponse(record) : null;
}

export async function getActiveVoteForParticipant(
  decisionId: string,
  participantId: string,
): Promise<InitiativeDecisionVote | null> {
  const record = await findInitiativeDecisionVoteByDecisionAndParticipant(decisionId, participantId);

  return record ? toVoteResponse(record) : null;
}

export async function getActiveVoteForVisitor(
  decisionId: string,
  visitorKey: string,
): Promise<InitiativeDecisionVote | null> {
  const record = await findInitiativeDecisionVoteByDecisionAndVisitor(decisionId, visitorKey);
  return record ? toVoteResponse(record) : null;
}

export async function listVotesForDecision(decisionId: string): Promise<InitiativeDecisionVote[]> {
  const records = await listInitiativeDecisionVotesByDecision(decisionId);

  return records.map((record) => toVoteResponse(record));
}

export async function listVotesForParticipant(
  participantId: string,
): Promise<InitiativeDecisionVote[]> {
  const records = await listInitiativeDecisionVotesByParticipant(participantId);

  return records.map((record) => toVoteResponse(record));
}

export async function listAllVotes(): Promise<InitiativeDecisionVote[]> {
  const records = await listAllInitiativeDecisionVotes();

  return records.map((record) => toVoteResponse(record));
}

export async function listAllVoteHistory(): Promise<InitiativeDecisionVoteHistoryEntry[]> {
  return listAllInitiativeDecisionVoteHistory();
}

export async function listVoteHistoryForDecision(
  decisionId: string,
): Promise<InitiativeDecisionVoteHistoryEntry[]> {
  return listInitiativeDecisionVoteHistoryByDecision(decisionId);
}

export async function listVoteHistoryForParticipant(
  decisionId: string,
  participantId: string,
): Promise<InitiativeDecisionVoteHistoryEntry[]> {
  return listInitiativeDecisionVoteHistoryByParticipant(decisionId, participantId);
}

export async function countActiveVotesForDecision(decisionId: string): Promise<number> {
  const votes = await listVotesForDecision(decisionId);

  return votes.length;
}

/**
 * Pack 04 — Recall: remove the caller's effective vote so Select is unlocked again.
 * Prior history rows remain; the active vote document is deleted.
 */
export async function recallInitiativeDecisionVoteForVoter(input: {
  decisionId: string;
  participantId?: string;
  visitorKey?: string;
  assertWritable?: (session: ClientSession) => Promise<void>;
}): Promise<boolean> {
  assertDecisionVoteVoterIdentity(input);
  if (input.assertWritable) {
    return runMongoTransaction(async (session) => {
      await input.assertWritable?.(session);
      const existing = await findExistingVoteForVoter(input, { session });
      return existing ? deleteInitiativeDecisionVoteById(existing.voteId, { session }) : false;
    });
  }
  const existing = await findExistingVoteForVoter(input);
  if (!existing) {
    return false;
  }

  return deleteInitiativeDecisionVoteById(existing.voteId);
}

/**
 * Test-only cleanup helper (unchanged name/signature from pre-Task-31,
 * still scoped narrowly to one participant's own votes and their history —
 * Recovery Task 31 Part 19). A participant may now have at most one Vote
 * per Decision but could have voted on multiple Decisions across a test
 * run, so history is removed per-`voteId` after first listing that
 * participant's votes, never by a blanket `participantId` history query.
 */
export async function deleteVotesByParticipantIdForTests(participantId: string): Promise<void> {
  const votes = await listInitiativeDecisionVotesByParticipant(participantId);

  for (const vote of votes) {
    await deleteInitiativeDecisionVoteHistoryByVoteIdForTests(vote.voteId);
  }

  await deleteInitiativeDecisionVotesByParticipantIdForTests(participantId);
}

/** New in Recovery Task 31: decision-scoped counterpart, for concurrency fixtures spanning multiple participants on one Decision. */
export async function deleteVotesByDecisionIdForTests(decisionId: string): Promise<void> {
  // Fix 07A — Recall leaves orphan history; purge votes + history for the Decision.
  await deleteInitiativeDecisionVotesAndHistoryForDecision(decisionId);
}
