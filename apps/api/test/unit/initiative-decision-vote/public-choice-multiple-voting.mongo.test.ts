import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";

import type { Initiative, InitiativeDecisionVote } from "@hu/types";
import express from "express";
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
import { replaceInitiativesPreservingFirstPublishedAt } from "../../../src/modules/initiatives/persistence/replace-initiatives-preserving-first-published-at.js";
import {
  createPublicChoiceCandidateForInitiative,
  deletePublicChoiceCandidateForInitiative,
} from "../../../src/modules/public-choice-candidate/public-choice-candidate.service.js";
import { updatePublicChoiceCandidate } from "../../../src/modules/public-choice-candidate/persistence/public-choice-candidate.repository.js";

const database = `hu_test_multi_vote_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const owner = { participantId: "multi-vote-fixture-owner" };
let replSet: MongoMemoryReplSet | undefined;
let server: ReturnType<ReturnType<typeof express>["listen"]> | undefined;
let baseUrl: string;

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
    lifecyclePhase: "discussion",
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
  request: "select" | "withdraw" | "abstain" | "support" | "read",
  candidateId?: string,
) {
  const path = request === "read" ? "/my-vote"
    : request === "withdraw" ? `/vote/candidates/${encodeURIComponent(candidateId ?? "")}`
    : "/vote";
  const method = request === "read" ? "GET" : request === "withdraw" ? "DELETE" : "POST";
  const response = await fetch(`${baseUrl}/${decisionId}${path}`, {
    method,
    headers: {
      cookie: `hu_initiative_visitor=${visitorKey}`,
      ...(method === "POST" ? { "content-type": "application/json" } : {}),
    },
    ...(method === "POST"
      ? { body: JSON.stringify({ choice: request === "select" ? "candidate" : request, candidateId }) }
      : {}),
  });
  const body = await response.json() as { data: InitiativeDecisionVote | null; message: string };
  assert.equal(body.data?.visitorKey, undefined, "visitor identity must stay private");
  return { status: response.status, ...body };
}

const visitor = "multiple-vote-visitor";
const secondVisitor = "different-vote-visitor";
const candidateSet = (ballot: InitiativeDecisionVote | null) => new Set(ballot?.candidateIds);

describe("Public Choice voting on a real MongoDB replica set", {
  skip: getLockedMongoConfigForTests() !== null
    ? "Run separately to use the suite-owned loopback replica set."
    : false,
}, () => {
  before(async () => {
    process.env.NODE_TEST_ENV = "true";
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
    const app = express();
    app.use(express.json(), voteRouter);
    await new Promise<void>((resolve, reject) => {
      server = app.listen(0, "127.0.0.1", resolve);
      server.on("error", reject);
    });
    baseUrl = `http://127.0.0.1:${(server?.address() as AddressInfo).port}`;
  });

  after(async () => {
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

  it("keeps the first-publication voting mode through stale Mongo snapshot replacements", async () => {
    const records: Record<string, object> = {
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
  });
});
