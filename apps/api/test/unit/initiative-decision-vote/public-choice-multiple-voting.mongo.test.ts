import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";

import type { EditorCapabilityId, EditorGeographicScope, Initiative, InitiativeDecisionVote } from "@hu/types";
import cookieParser from "cookie-parser";
import express from "express";
import { Collection, MongoServerError } from "mongodb";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";

import {
  connectMongoClient,
  disconnectMongoClient,
} from "../../../src/infrastructure/mongodb/mongo-connection.js";
import { lockExplicitIsolatedMongoTestConfig } from "../../../src/infrastructure/mongodb/explicit-isolated-mongo-test.js";
import { getLockedMongoConfigForTests } from "../../../src/infrastructure/mongodb/mongo-config.js";
import { getMongoDatabase } from "../../../src/infrastructure/mongodb/mongo-database.js";
import { ensureMongoIndexes } from "../../../src/infrastructure/mongodb/mongo-indexes.js";
import { MONGO_COLLECTIONS } from "../../../src/infrastructure/mongodb/mongo-collections.js";
import { runMongoTransaction } from "../../../src/infrastructure/mongodb/mongo-transaction.js";
import { createAccessToken } from "../../../src/modules/auth/auth-tokens.js";
import { insertAuthUser, markAuthUserEmailVerified } from "../../../src/modules/auth/auth-user.repository.js";
import { insertEditorGrant } from "../../../src/modules/editor-grants/editor-grant.repository.js";
import {
  closeInitiativeCollectiveDecision,
  closeInitiativeCollectiveDecisionAtScheduledEnd,
} from "../../../src/modules/initiative-collective-decision/initiative-collective-decision.service.js";
import { createDecision } from "../../../src/modules/initiative-collective-decision/initiative-collective-decision.store.js";
import voteRouter from "../../../src/modules/initiative-collective-decision/initiative-collective-decision-vote.routes.js";
import {
  assertCandidateBallotWritable,
  prepareCandidateBallotWrite,
  terminateCandidateVoting,
} from "../../../src/modules/initiative-collective-decision/public-choice-election-write-boundary.js";
import { getPublicInitiativeCollectiveDecision } from "../../../src/modules/initiative-collective-decision/public-initiative-collective-decision.projection.js";
import {
  castOrUpdateInitiativeDecisionVote,
  computePublicChoiceBallotAggregatesForDecision,
} from "../../../src/modules/initiative-decision-vote/initiative-decision-vote.service.js";
import {
  listVotesForDecision,
  mutateMultipleChoiceBallot,
} from "../../../src/modules/initiative-decision-vote/initiative-decision-vote.store.js";
import { createInitiative } from "../../../src/modules/initiatives/initiative.store.js";
import initiativesRouter from "../../../src/modules/initiatives/initiative.routes.js";
import { replaceInitiativesPreservingFirstPublishedAt } from "../../../src/modules/initiatives/persistence/replace-initiatives-preserving-first-published-at.js";
import {
  createPublicChoiceCandidateForInitiative,
  deletePublicChoiceCandidateForInitiative,
} from "../../../src/modules/public-choice-candidate/public-choice-candidate.service.js";
import { updatePublicChoiceCandidate } from "../../../src/modules/public-choice-candidate/persistence/public-choice-candidate.repository.js";
import { findPublicChoiceResultsSnapshotByDecision } from "../../../src/modules/public-choice-results-retention/public-choice-results-snapshot.repository.js";
import { logger } from "../../../src/shared/observability/logger.js";

const database = `hu_test_multi_vote_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const owner = { participantId: "multi-vote-fixture-owner" };
let replSet: MongoMemoryReplSet | undefined;
let server: ReturnType<ReturnType<typeof express>["listen"]> | undefined;
let baseUrl: string;
let ownerToken: string;
const previousInitiativePersistence = process.env.INITIATIVE_PERSISTENCE;
const singleMode = "SELECT_ONE_CANDIDATE";
const multipleMode = "SELECT_MULTIPLE_CANDIDATES";

async function fixture(options: {
  mode?: Initiative["metadata"]["ballotMode"];
  scope?: Initiative["metadata"]["participationScope"];
  closesAt?: string;
} = {}) {
  const initiativeId = `initiative-${randomUUID()}`;
  const now = new Date();
  const participationScope = options.scope ?? "world";
  const initiative: Initiative = {
    initiativeId,
    stewardId: owner.participantId,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    title: "Test election",
    description: "Test election description",
    status: "discussion",
    lifecyclePhase: "projected",
    lifecycleProfile: "PUBLIC_CHOICE",
    visibility: { policy: "public" },
    metadata: {
      category: "",
      tags: [],
      region: "",
      language: "en",
      activityArea: "",
      participationScope,
      countrySlug: participationScope === "world" ? undefined : "ca",
      ...(participationScope === "region" || participationScope === "community"
        ? { regionSlug: "ontario" }
        : {}),
      communitySlug: participationScope === "community" ? "toronto" : "",
      ballotMode: options.mode ?? "SELECT_MULTIPLE_CANDIDATES",
    },
    revisions: [],
    contributions: [],
    timeline: [],
  };
  createInitiative(initiative);
  await getMongoDatabase().collection<Initiative & { _id: string }>(MONGO_COLLECTIONS.initiatives)
    .updateOne({ _id: initiativeId }, { $setOnInsert: initiative }, { upsert: true });
  const decision = createDecision({
    decisionId: `collective-decision-${randomUUID()}`,
    decisionSessionId: null,
    initiativeId,
    stewardId: owner.participantId,
    sequenceNumber: 1,
    participationScope,
    status: "opened",
    question: initiative.title,
    closesAt: options.closesAt ?? new Date(now.getTime() + 120_000).toISOString(),
    openedAt: new Date(now.getTime() - 10_000).toISOString(),
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  });
  const candidates = [];
  for (const name of ["A", "B", "C", "D"]) {
    candidates.push(await createPublicChoiceCandidateForInitiative(owner, initiativeId, { name }));
  }
  return { initiative, decision, candidates };
}

async function voteRequest(
  decisionId: string,
  visitorKey: string,
  request: "select" | "withdraw" | "abstain" | "support" | "read" | "recall",
  candidateId?: string,
  ballotModeRevision?: number,
) {
  const path = request === "read" ? "/my-vote"
    : request === "withdraw" ? `/vote/candidates/${encodeURIComponent(candidateId ?? "")}`
    : "/vote";
  const method = request === "read" ? "GET" : request === "withdraw" || request === "recall" ? "DELETE" : "POST";
  const revision = ballotModeRevision === undefined ? "" : `?ballotModeRevision=${ballotModeRevision}`;
  const response = await fetch(`${baseUrl}/${decisionId}${path}${revision}`, {
    method,
    headers: {
      cookie: `hu_initiative_visitor=${visitorKey}`,
      ...(method === "POST" ? { "content-type": "application/json" } : {}),
    },
    ...(method === "POST"
      ? { body: JSON.stringify({ choice: request === "select" ? "candidate" : request, candidateId }) }
      : {}),
  });
  const body = await response.json() as { data: InitiativeDecisionVote | null; message: string; meta?: { code?: string } };
  assert.equal(body.data?.visitorKey, undefined, "visitor identity must stay private");
  return { status: response.status, ...body };
}

const visitor = "multiple-vote-visitor";
const secondVisitor = "different-vote-visitor";
const candidateSet = (ballot: InitiativeDecisionVote | null) => new Set(ballot?.candidateIds);

async function authenticatedActor(
  participantId: string,
  capabilities?: EditorCapabilityId[],
  geographicScope: EditorGeographicScope = { level: "WORLD" },
) {
  const email = `${participantId}@fixture.invalid`;
  const user = await insertAuthUser({ email, displayName: "Voting mode fixture", password: "Fixture-only-password1!" }, participantId);
  await markAuthUserEmailVerified(user.userId);
  if (capabilities) {
    const now = new Date().toISOString();
    await insertEditorGrant({
      editorGrantId: randomUUID(), participantId, status: "ACTIVE", capabilities, geographicScope,
      assignedByAdminParticipantId: "fixture-admin", createdAt: now, updatedAt: now,
    });
  }
  return createAccessToken({ sub: user.userId, memberId: participantId, role: "member", displayName: user.displayName, email });
}

async function modeRequest(
  initiativeId: string,
  token?: string,
  input?: { ballotMode: typeof singleMode | typeof multipleMode; expectedBallotModeRevision: number; confirmed?: boolean },
) {
  const response = await fetch(`${baseUrl}/api/v1/initiatives/${initiativeId}/voting-mode`, {
    method: input ? "PATCH" : "GET",
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(input ? { "content-type": "application/json" } : {}),
    },
    ...(input ? { body: JSON.stringify(input) } : {}),
  });
  const body = await response.json() as {
    data: { ballotMode: string; ballotModeRevision: number; editable: boolean } | null;
    meta?: { code?: string };
    message?: string;
  };
  return { status: response.status, ...body };
}

describe("Public Choice voting on a real MongoDB replica set", {
  skip: getLockedMongoConfigForTests() !== null
    ? "Run separately to use the suite-owned loopback replica set."
    : false,
}, () => {
  before(async () => {
    process.env.NODE_TEST_ENV = "true";
    process.env.JWT_ACCESS_SECRET ??= "isolated-mode-test-access-secret";
    process.env.JWT_REFRESH_SECRET ??= "isolated-mode-test-refresh-secret";
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: "wiredTiger" },
      instanceOpts: [{ ip: "127.0.0.1" }],
    });
    const uri = replSet.getUri(database);
    assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:/);
    lockExplicitIsolatedMongoTestConfig({ uri, database });
    await connectMongoClient();
    assert.equal(getMongoDatabase().databaseName, database);
    await ensureMongoIndexes();
    // Exercise the Production transaction's targeted initiative update. The
    // fixture explicitly seeds the initiative collection alongside the store.
    process.env.INITIATIVE_PERSISTENCE = "mongodb";
    ownerToken = await authenticatedActor(owner.participantId);
    const app = express();
    app.use(express.json(), cookieParser(), voteRouter);
    app.use("/api/v1/initiatives", initiativesRouter);
    await new Promise<void>((resolve, reject) => {
      server = app.listen(0, "127.0.0.1", resolve);
      server.on("error", reject);
    });
    baseUrl = `http://127.0.0.1:${(server?.address() as AddressInfo).port}`;
  });

  after(async () => {
    if (previousInitiativePersistence === undefined) delete process.env.INITIATIVE_PERSISTENCE;
    else process.env.INITIATIVE_PERSISTENCE = previousInitiativePersistence;
    try {
      if (server) await new Promise<void>((resolve) => server?.close(() => resolve()));
    } finally {
      try {
        await disconnectMongoClient();
      } finally {
        await replSet?.stop({ doCleanup: true });
      }
    }
  });

  it("preserves actionable validation and voting-window responses", async () => {
    const { decision, candidates } = await fixture();
    const missingChoice = await voteRequest(decision.decisionId, visitor, "select");
    assert.equal(missingChoice.status, 400);
    assert.equal(missingChoice.meta?.code, "VOTE_CANDIDATE_REQUIRED");

    const missingCandidate = await voteRequest(decision.decisionId, visitor, "select", randomUUID());
    assert.equal(missingCandidate.status, 400);
    assert.equal(missingCandidate.meta?.code, "VOTE_CANDIDATE_UNAVAILABLE");

    const closed = await fixture({ closesAt: new Date(Date.now() - 1_000).toISOString() });
    const expired = await voteRequest(closed.decision.decisionId, visitor, "select", candidates[0]!.candidateId);
    assert.equal(expired.status, 409);
    assert.equal(expired.meta?.code, "VOTE_WINDOW_CLOSED");
  });

  it("keeps ballot dependency details in server logs, not validation responses", async (t) => {
    const { decision, candidates } = await fixture();
    const log = t.mock.method(logger, "error", () => {});
    t.mock.method(Collection.prototype, "findOneAndUpdate", async () => {
      throw new Error("Vote write failed", {
        cause: new MongoServerError({ message: "Ballot collection not found: private_fixture.ballot_storage" }),
      });
    });

    const failed = await voteRequest(decision.decisionId, visitor, "select", candidates[0]!.candidateId);
    assert.equal(failed.status, 500);
    assert.equal(failed.data, null);
    assert.equal(failed.meta?.code, "INTERNAL_ERROR");
    assert.doesNotMatch(JSON.stringify(failed), /private_fixture|Vote write failed|MongoServerError/);
    assert.equal(log.mock.calls[0]?.arguments[0], "http.request_failed");
    assert.match(JSON.stringify(log.mock.calls[0]?.arguments), /private_fixture\.ballot_storage/);
  });

  it("adds all candidates concurrently, deduplicates retries, and withdraws independently", async () => {
    const { initiative, decision, candidates } = await fixture();
    const { decisionId } = decision;
    const ids = candidates.map(({ candidateId }) => candidateId);
    const [a, b, c, d] = ids as [string, string, string, string];
    const casts = await Promise.all([...ids, a].map((id) => voteRequest(decisionId, visitor, "select", id)));
    for (const cast of casts) assert.equal(cast.status, 201, cast.message);
    assert.deepEqual(candidateSet((await voteRequest(decisionId, visitor, "read")).data), new Set(ids));
    assert.equal((await listVotesForDecision(decisionId)).length, 1);
    await assert.rejects(() => deletePublicChoiceCandidateForInitiative(owner, initiative.initiativeId, a),
      /cannot be deleted after voting/);

    await voteRequest(decisionId, visitor, "withdraw", d);
    const mutations = await Promise.all([
      voteRequest(decisionId, visitor, "withdraw", a),
      voteRequest(decisionId, visitor, "select", d),
      voteRequest(decisionId, visitor, "withdraw", a),
    ]);
    assert.deepEqual(mutations.map(({ status }) => status), [200, 201, 200]);
    assert.deepEqual(candidateSet((await voteRequest(decisionId, visitor, "read")).data), new Set([b, c, d]));
    for (const id of [b, c, d]) {
      assert.equal((await voteRequest(decisionId, visitor, "withdraw", id)).status, 200);
    }
    assert.equal((await voteRequest(decisionId, visitor, "read")).data, null);
    assert.equal((await listVotesForDecision(decisionId)).length, 0);
    assert.equal((await voteRequest(decisionId, visitor, "select", a)).status, 201,
      "recast after final withdrawal must not collide with previous history");
  });

  it("counts unique voters, not selections, and preserves historical moderated support", async () => {
    const { initiative, decision, candidates } = await fixture();
    const { decisionId } = decision;
    const first = candidates[0]!;
    const zero = await computePublicChoiceBallotAggregatesForDecision(decisionId, initiative);
    assert.equal(zero.ballotMode, "SELECT_MULTIPLE_CANDIDATES");
    assert.equal(zero.totalEffectiveVoters, 0);
    for (const { candidateId } of candidates) {
      assert.equal((await voteRequest(decisionId, visitor, "select", candidateId)).status, 201);
    }
    assert.equal((await voteRequest(decisionId, secondVisitor, "abstain")).status, 201);
    await updatePublicChoiceCandidate({ ...first, administrativelyBlocked: true });
    assert.ok((await voteRequest(decisionId, secondVisitor, "select", first.candidateId)).status >= 400);
    const results = await computePublicChoiceBallotAggregatesForDecision(decisionId, initiative);
    assert.equal(results.ballotMode, "SELECT_MULTIPLE_CANDIDATES");
    if (results.ballotMode !== "SELECT_MULTIPLE_CANDIDATES") assert.fail("Wrong voting mode");
    assert.equal(results.totalEffectiveVoters, 2);
    assert.equal(results.abstain, 1);
    assert.equal(results.abstainPercentage, 50);
    assert.equal(results.totalCandidateSelections, 4);
    assert.deepEqual(results.candidates.map(({ count, percentage, rank }) => [count, percentage, rank]),
      Array.from({ length: 4 }, () => [1, 50, 1]));
    const projection = await getPublicInitiativeCollectiveDecision(decisionId);
    assert.ok(projection);
    assert.doesNotMatch(JSON.stringify(projection),
      /candidateIds|visitorKey|multiple-vote-visitor|different-vote-visitor/);

    const otherBallot = await voteRequest(decisionId, secondVisitor, "read");
    assert.equal(otherBallot.data?.choice, "abstain");
    assert.equal((await voteRequest(decisionId, secondVisitor, "select", candidates[1]!.candidateId)).data?.choice, "candidate");
    assert.equal((await voteRequest(decisionId, visitor, "abstain")).data?.choice, "abstain");
    assert.equal(candidateSet((await voteRequest(decisionId, visitor, "read")).data).size, 0);
  });

  it("recomputes updates after Mongo transaction conflicts without the in-process queue", async () => {
    const { initiative, decision, candidates } = await fixture();
    const [a, b, c] = candidates.map(({ candidateId }) => candidateId) as [string, string, string];
    await prepareCandidateBallotWrite(decision);
    const write = (kind: "add" | "remove", candidateId: string) => mutateMultipleChoiceBallot({
      initiativeId: initiative.initiativeId,
      decisionId: decision.decisionId,
      visitorKey: visitor,
      mutation: { kind, candidateId },
      transparencyCohort: "unverified",
      assertWritable: (session, selectedCandidateId) =>
        assertCandidateBallotWritable(decision, session, selectedCandidateId),
    });
    await Promise.all([write("add", a), write("add", b), write("add", a)]);
    let rows = await listVotesForDecision(decision.decisionId);
    assert.equal(rows.length, 1);
    assert.deepEqual(candidateSet(rows[0]!), new Set([a, b]));
    await Promise.all([write("remove", a), write("add", c), write("remove", a)]);
    rows = await listVotesForDecision(decision.decisionId);
    assert.equal(rows.length, 1);
    assert.deepEqual(candidateSet(rows[0]!), new Set([b, c]));
  });

  it("preserves Single, legacy support/oppose and existing geographic eligibility", async () => {
    const single = await fixture({ mode: "SELECT_ONE_CANDIDATE" });
    const legacy = await fixture({ mode: "SUPPORT_OPPOSE" });
    for (const { candidateId } of single.candidates.slice(0, 2)) {
      const response = await voteRequest(single.decision.decisionId, visitor, "select", candidateId);
      assert.equal(response.status, 201, response.message);
      assert.equal(response.data?.candidateId, candidateId);
      assert.equal(response.data?.candidateIds, undefined);
    }
    assert.equal((await voteRequest(legacy.decision.decisionId, visitor, "support")).data?.choice, "support");
    for (const scope of ["world", "country", "region", "community"] as const) {
      const { decision, candidates } = await fixture({ scope });
      const candidateId = candidates[0]!.candidateId;
      const ballot = await castOrUpdateInitiativeDecisionVote({ participantId: `${visitor}-${scope}` },
        decision.decisionId, { choice: "candidate", candidateId });
      assert.deepEqual(candidateSet(ballot), new Set([candidateId]));
    }
  });

  it("rejects subsequent select and withdrawal after a ballot races manual closure", async () => {
    const { decision, candidates } = await fixture();
    const candidateId = candidates[0]!.candidateId;
    const { decisionId } = decision;
    const [cast, closed] = await Promise.all([
      voteRequest(decisionId, visitor, "select", candidateId),
      closeInitiativeCollectiveDecision(owner, decisionId),
    ]);
    assert.equal(closed.status, "closed");
    assert.ok([201, 409].includes(cast.status), cast.message);
    const stored = await listVotesForDecision(decisionId);
    assert.equal(stored.length, cast.status === 201 ? 1 : 0);
    for (const request of ["select", "withdraw"] as const) {
      assert.equal((await voteRequest(decisionId, visitor, request, candidateId)).status, 409);
    }
  });

  it("rejects stale opened decisions at the durable cutoff and at the scheduled deadline", async () => {
    const { decision } = await fixture();
    await prepareCandidateBallotWrite(decision);
    await terminateCandidateVoting(decision, { status: "closed", at: new Date().toISOString() });
    await assert.rejects(() => runMongoTransaction(async (session) => {
      await assertCandidateBallotWritable(decision, session);
      return true;
    }), /voting window has closed/);

    const expired = await fixture({ closesAt: new Date(Date.now() - 1000).toISOString() });
    await prepareCandidateBallotWrite(expired.decision);
    await assert.rejects(() => runMongoTransaction(async (session) => {
      await assertCandidateBallotWritable(expired.decision, session);
      return true;
    }), /voting window has closed/);
    const closed = await closeInitiativeCollectiveDecisionAtScheduledEnd(expired.decision.decisionId);
    assert.equal(closed?.closedAt, expired.decision.closesAt);
  });

  it("serializes a database close with an already in-flight ballot transaction", async () => {
    const { decision } = await fixture();
    await prepareCandidateBallotWrite(decision);
    const fenceAcquired = Promise.withResolvers<void>();
    const releaseTransaction = Promise.withResolvers<void>();
    const ballot = runMongoTransaction(async (session) => {
      await assertCandidateBallotWritable(decision, session);
      fenceAcquired.resolve();
      await releaseTransaction.promise;
      return true;
    }).catch((error: unknown) => {
      fenceAcquired.reject(error);
      throw error;
    });
    await fenceAcquired.promise;
    const cutoff = terminateCandidateVoting(decision, { status: "closed", at: new Date().toISOString() });
    releaseTransaction.resolve();
    assert.equal(await ballot, true);
    assert.equal((await cutoff).status, "closed");
    // Same process-local decision snapshot is stale; only the Mongo cutoff
    // prevents another transaction from obtaining the write fence.
    await assert.rejects(() => runMongoTransaction(async (session) => {
      await assertCandidateBallotWritable(decision, session);
      return true;
    }), /voting window has closed/);
  });

  it("changes a live Voting Mode without rewriting ballots or history, and rejects stale submissions", async () => {
    const { initiative, decision, candidates } = await fixture({ mode: singleMode });
    const { initiativeId } = initiative;
    const { decisionId } = decision;
    const first = candidates[0]!.candidateId;
    const second = candidates[1]!.candidateId;
    const patch = (ballotMode: typeof singleMode | typeof multipleMode, revision: number) =>
      modeRequest(initiativeId, ownerToken, { ballotMode, expectedBallotModeRevision: revision, confirmed: true });

    assert.deepEqual((await modeRequest(initiativeId, ownerToken)).data, {
      ballotMode: singleMode, ballotModeRevision: 0, editable: true,
    });
    assert.equal((await voteRequest(decisionId, visitor, "select", first, 0)).status, 201);
    assert.equal((await voteRequest(decisionId, secondVisitor, "abstain")).status, 201);
    const history = getMongoDatabase().collection(MONGO_COLLECTIONS.initiativeDecisionVoteHistory);
    const originalHistory = await history.find({ decisionId }).sort({ _id: 1 }).toArray();
    const originals = await listVotesForDecision(decisionId);
    assert.equal(originals.length, 2);

    const missingConfirmation = await modeRequest(initiativeId, ownerToken, {
      ballotMode: multipleMode, expectedBallotModeRevision: 0,
    });
    assert.equal(missingConfirmation.meta?.code, "PUBLIC_CHOICE_BALLOT_MODE_CONFIRMATION_REQUIRED");
    const widened = await patch(multipleMode, 0);
    assert.equal(widened.status, 200, widened.message);
    assert.deepEqual(widened.data, { ballotMode: multipleMode, ballotModeRevision: 1, editable: true });
    assert.deepEqual(await listVotesForDecision(decisionId), originals);
    assert.deepEqual(await history.find({ decisionId }).sort({ _id: 1 }).toArray(), originalHistory);

    const publicResult = await getPublicInitiativeCollectiveDecision(decisionId);
    assert.equal(publicResult?.ballotMode, multipleMode);
    assert.equal(publicResult?.ballotModeRevision, 1);
    assert.equal(publicResult?.ballotAggregates?.ballotMode, multipleMode);
    if (publicResult?.ballotAggregates?.ballotMode !== multipleMode) assert.fail("Wrong voting mode");
    assert.equal(publicResult.ballotAggregates.totalEffectiveVoters, 2);
    assert.equal(publicResult.ballotAggregates.abstain, 1);
    assert.equal(publicResult.ballotAggregates.candidates.find((c) => c.candidateId === first)?.count, 1);
    assert.deepEqual(candidateSet((await voteRequest(decisionId, visitor, "read")).data), new Set([first]));
    assert.equal((await voteRequest(decisionId, secondVisitor, "read")).data?.choice, "abstain");
    for (const [request, revision] of [["select", 0], ["abstain", 0], ["recall", 0], ["withdraw", undefined]] as const) {
      const stale = await voteRequest(decisionId, visitor, request, first, revision);
      assert.equal(stale.status, 409, stale.message);
      assert.equal(stale.meta?.code, "PUBLIC_CHOICE_BALLOT_MODE_STALE");
    }
    assert.deepEqual(await history.find({ decisionId }).sort({ _id: 1 }).toArray(), originalHistory);

    assert.equal((await voteRequest(decisionId, visitor, "select", second, 1)).status, 201);
    const conflict = await patch(singleMode, 1);
    assert.equal(conflict.status, 409, conflict.message);
    assert.equal(conflict.meta?.code, "PUBLIC_CHOICE_BALLOT_MODE_CONFLICT");
    assert.deepEqual(candidateSet((await voteRequest(decisionId, visitor, "read")).data), new Set([first, second]));

    assert.equal((await voteRequest(decisionId, visitor, "withdraw", second, 1)).status, 200);
    const narrowed = await patch(singleMode, 1);
    assert.equal(narrowed.status, 200, narrowed.message);
    assert.equal(narrowed.data?.ballotModeRevision, 2);
    const ballot = (await voteRequest(decisionId, visitor, "read")).data;
    assert.equal(ballot?.candidateId, first);
    assert.equal(ballot?.candidateIds, undefined);
    assert.equal((await voteRequest(decisionId, secondVisitor, "read")).data?.choice, "abstain");
    assert.equal((await patch(multipleMode, 0)).meta?.code, "PUBLIC_CHOICE_BALLOT_MODE_STALE");
    const final = await getPublicInitiativeCollectiveDecision(decisionId);
    assert.equal(final?.ballotMode, singleMode);
    assert.equal(final?.ballotModeRevision, 2);
    if (final?.ballotAggregates?.ballotMode !== singleMode) assert.fail("Wrong voting mode");
    assert.equal(final.ballotAggregates.totalEffectiveVoters, 2);
    assert.equal(final.ballotAggregates.candidates.find((c) => c.candidateId === first)?.count, 1);
  });

  it("requires ownership or explicitly scoped PUBLIC_CHOICE_EDIT authority for a live Voting Mode change", async () => {
    const { initiativeId } = (await fixture({ mode: singleMode })).initiative;
    const plain = await authenticatedActor("mode-test-ordinary-user");
    const ordinaryEditor = await authenticatedActor("mode-test-ordinary-editor", ["INITIATIVE_EDIT"]);
    const localEditor = await authenticatedActor("mode-test-local-editor", ["PUBLIC_CHOICE_EDIT"], {
      level: "COUNTRY", countryCode: "CA",
    });
    const electionEditor = await authenticatedActor("mode-test-election-editor", ["PUBLIC_CHOICE_EDIT"]);
    const input = { ballotMode: multipleMode, expectedBallotModeRevision: 0, confirmed: true } as const;
    assert.equal((await modeRequest(initiativeId, undefined, input)).status, 401);
    for (const token of [plain, ordinaryEditor, localEditor]) {
      const denied = await modeRequest(initiativeId, token, input);
      assert.equal(denied.status, 403, denied.message);
    }
    assert.equal((await modeRequest(initiativeId, electionEditor)).data?.editable, true);
    const allowed = await modeRequest(initiativeId, electionEditor, input);
    assert.equal(allowed.status, 200, allowed.message);
    assert.equal((await modeRequest(initiativeId, ownerToken)).data?.ballotMode, multipleMode);
  });

  it("serializes live Voting Mode against an in-flight second selection under the Mongo fence", async () => {
    const { initiative, decision, candidates } = await fixture({ mode: multipleMode });
    const first = candidates[0]!.candidateId;
    const second = candidates[1]!.candidateId;
    const { decisionId } = decision;
    assert.equal((await voteRequest(decisionId, visitor, "select", first, 0)).status, 201);
    const locked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const vote = mutateMultipleChoiceBallot({
      initiativeId: initiative.initiativeId, decisionId, visitorKey: visitor,
      transparencyCohort: "unverified", mutation: { kind: "add", candidateId: second },
      assertWritable: async (session, selectedCandidateId) => {
        await assertCandidateBallotWritable(decision, session, selectedCandidateId, {
          ballotMode: multipleMode, ballotModeRevision: 0,
        });
        locked.resolve();
        await release.promise;
      },
    }).catch((error: unknown) => { locked.reject(error); throw error; });
    await locked.promise;
    const transition = modeRequest(initiative.initiativeId, ownerToken, {
      ballotMode: singleMode, expectedBallotModeRevision: 0, confirmed: true,
    });
    release.resolve();
    assert.deepEqual(candidateSet(await vote), new Set([first, second]));
    assert.equal((await transition).meta?.code, "PUBLIC_CHOICE_BALLOT_MODE_CONFLICT");
    assert.equal((await modeRequest(initiative.initiativeId, ownerToken)).data?.ballotModeRevision, 0);
  });

  it("rejects an in-flight stale ballot transaction when the live Voting Mode change wins", async () => {
    const { initiative, decision, candidates } = await fixture({ mode: multipleMode });
    const { decisionId } = decision;
    const first = candidates[0]!.candidateId;
    const second = candidates[1]!.candidateId;
    assert.equal((await voteRequest(decisionId, visitor, "select", first, 0)).status, 201);
    const initial = await listVotesForDecision(decisionId);
    const read = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const stale = assert.rejects(mutateMultipleChoiceBallot({
      initiativeId: initiative.initiativeId, decisionId, visitorKey: visitor,
      transparencyCohort: "unverified", mutation: { kind: "add", candidateId: second },
      assertWritable: async (session, selectedCandidateId) => {
        // The transaction has read the ballot but has not yet written the fence.
        read.resolve();
        await release.promise;
        await assertCandidateBallotWritable(decision, session, selectedCandidateId, {
          ballotMode: multipleMode, ballotModeRevision: 0,
        });
      },
    }), { code: "PUBLIC_CHOICE_BALLOT_MODE_STALE" });
    await Promise.race([read.promise, stale]);
    try {
      const changed = await modeRequest(initiative.initiativeId, ownerToken, {
        ballotMode: singleMode, expectedBallotModeRevision: 0, confirmed: true,
      });
      assert.equal(changed.status, 200, changed.message);
    } finally {
      release.resolve();
    }
    await stale;
    assert.deepEqual(await listVotesForDecision(decisionId), initial);
    assert.equal((await voteRequest(decisionId, visitor, "read")).data?.candidateId, first);
  });

  it("uses the winning live Voting Mode at closure and blocks closed, cancelled, expired and legacy edits", async () => {
    const { initiative, decision, candidates } = await fixture({ mode: singleMode });
    const first = candidates[0]!.candidateId;
    assert.equal((await voteRequest(decision.decisionId, visitor, "select", first)).status, 201);
    const input = { ballotMode: multipleMode, expectedBallotModeRevision: 0, confirmed: true } as const;
    const [changed, closed] = await Promise.all([
      modeRequest(initiative.initiativeId, ownerToken, input),
      closeInitiativeCollectiveDecision(owner, decision.decisionId),
    ]);
    assert.equal(closed.status, "closed");
    assert.ok([200, 409].includes(changed.status), changed.message);
    const final = await getPublicInitiativeCollectiveDecision(decision.decisionId);
    assert.equal(final?.ballotMode, changed.status === 200 ? multipleMode : singleMode);
    assert.ok(final);
    const snapshot = await findPublicChoiceResultsSnapshotByDecision(decision.decisionId);
    assert.ok(snapshot, "expected a frozen results snapshot");
    assert.equal(snapshot.ballotModeRevision, changed.status === 200 ? 1 : 0);
    assert.equal(snapshot.ballotMode, final.ballotMode);
    assert.deepEqual(snapshot.ballotAggregates, final.ballotAggregates);
    const denied = await modeRequest(initiative.initiativeId, ownerToken, {
      ballotMode: changed.status === 200 ? singleMode : multipleMode,
      expectedBallotModeRevision: changed.status === 200 ? 1 : 0, confirmed: true,
    });
    assert.equal(denied.meta?.code, "PUBLIC_CHOICE_BALLOT_MODE_CLOSED");
    assert.deepEqual((await getPublicInitiativeCollectiveDecision(decision.decisionId))?.ballotAggregates, final.ballotAggregates);

    const cancelled = await fixture({ mode: singleMode });
    await terminateCandidateVoting(cancelled.decision, { status: "cancelled", at: new Date().toISOString() });
    assert.equal((await modeRequest(cancelled.initiative.initiativeId, ownerToken, input)).meta?.code,
      "PUBLIC_CHOICE_BALLOT_MODE_CLOSED");
    const ended = await fixture({ mode: singleMode, closesAt: new Date(Date.now() - 1_000).toISOString() });
    assert.equal((await modeRequest(ended.initiative.initiativeId, ownerToken, input)).meta?.code,
      "PUBLIC_CHOICE_BALLOT_MODE_CLOSED");
    const legacy = await fixture({ mode: "SUPPORT_OPPOSE" });
    assert.equal((await modeRequest(legacy.initiative.initiativeId, ownerToken)).data?.editable, false);
    assert.ok((await modeRequest(legacy.initiative.initiativeId, ownerToken, input)).status >= 400);
    assert.equal((await voteRequest(legacy.decision.decisionId, visitor, "support")).data?.choice, "support");
  });

  it("keeps the latest live voting revision and unchanged first-publication defaults through stale Mongo snapshots", async () => {
    const { initiative, decision } = await fixture({ mode: singleMode });
    const { initiativeId } = initiative;
    const snapshot = structuredClone(initiative);
    const result = await modeRequest(initiativeId, ownerToken, {
      ballotMode: multipleMode, expectedBallotModeRevision: 0, confirmed: true,
    });
    assert.equal(result.status, 200, result.message);
    const records: Record<string, object> = {
      [initiativeId]: snapshot,
      first: {
        lifecycleProfile: "PUBLIC_CHOICE",
        lifecyclePhase: "published",
        firstPublishedAt: new Date().toISOString(),
        metadata: { ballotMode: "SELECT_MULTIPLE_CANDIDATES" },
      },
      legacyDefault: {
        lifecycleProfile: "PUBLIC_CHOICE",
        lifecyclePhase: "projected",
        metadata: {},
      },
    };
    await replaceInitiativesPreservingFirstPublishedAt(records);
    await replaceInitiativesPreservingFirstPublishedAt({
      [initiativeId]: { ...snapshot, lifecyclePhase: "draft" },
      first: { lifecycleProfile: "PUBLIC_CHOICE", lifecyclePhase: "draft", metadata: { title: "updated" } },
      legacyDefault: {
        lifecycleProfile: "PUBLIC_CHOICE",
        lifecyclePhase: "draft",
        metadata: { ballotMode: "SELECT_MULTIPLE_CANDIDATES" },
      },
    });
    const collection = getMongoDatabase().collection(MONGO_COLLECTIONS.initiatives);
    const persisted = await collection.find().toArray();
    assert.deepEqual(persisted.find(({ initiativeId }) => initiativeId === "first")?.metadata,
      { title: "updated", ballotMode: "SELECT_MULTIPLE_CANDIDATES" });
    assert.deepEqual(persisted.find(({ initiativeId }) => initiativeId === "legacyDefault")?.metadata, {});
    assert.equal(persisted.find((row) => row.initiativeId === initiativeId)?.metadata?.ballotMode, multipleMode);
    assert.equal(persisted.find((row) => row.initiativeId === initiativeId)?.metadata?.ballotModeRevision, 1);
    assert.equal((await getPublicInitiativeCollectiveDecision(decision.decisionId))?.ballotMode, multipleMode);
  });
});
