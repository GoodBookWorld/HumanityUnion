import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { after, before, mock, test } from "node:test";

import { PUBLIC_CHOICE_MAX_CANDIDATES, type Initiative } from "@hu/types";
import express from "express";
import { ClientSession, Collection, FindCursor, MongoClient } from "mongodb";

import type { AuthUserRecord } from "../../../src/modules/auth/auth-user.types.js";

process.env.INITIATIVE_PERSISTENCE = "memory";
process.env.INITIATIVE_BOOTSTRAP_SEED = "false";
process.env.NODE_TEST_ENV = "true";
process.env.MONGODB_URI = "mongodb://127.0.0.1:1";
process.env.MONGODB_DATABASE = "hu_candidate_route_unit_test";

const { disconnectMongoClient } = await import("../../../src/infrastructure/mongodb/mongo-connection.js");
const { setAuthUserLookupOverrideForTests } = await import("../../../src/modules/auth/auth-active-account-gate.js");
const { AuthPersistenceUnavailableError } = await import("../../../src/modules/auth/auth.errors.js");
const { createAccessToken } = await import("../../../src/modules/auth/auth-tokens.js");
const { createInitiative } = await import("../../../src/modules/initiatives/initiative.store.js");
const { memberReadService } = await import("../../../src/modules/member/application/member-read.service.js");
const { publicChoiceCandidateRouter, publicChoiceCandidatesByInitiativeRouter } = await import(
  "../../../src/modules/public-choice-candidate/public-choice-candidate.routes.js"
);
const { logger } = await import("../../../src/shared/observability/logger.js");

const now = "2026-01-01T00:00:00Z";
const fixture: AuthUserRecord = {
  userId: "candidate-test-user",
  memberId: "candidate-test-participant",
  displayName: "Candidate Test Participant",
  email: "participant@candidate.test",
  passwordHash: "",
  role: "admin",
  status: "active",
  emailVerificationStatus: "verified",
  createdAt: now,
  updatedAt: now,
};
const initiative: Initiative = {
  initiativeId: "election",
  stewardId: "another-participant",
  title: "Test election",
  description: "Test election",
  status: "completed",
  lifecyclePhase: "projected",
  lifecycleProfile: "PUBLIC_CHOICE",
  visibility: { policy: "public" },
  metadata: {
    category: "", tags: [], region: "", language: "en", activityArea: "", communitySlug: "",
    ballotMode: "SELECT_ONE_CANDIDATE",
  },
  createdAt: now,
  updatedAt: now,
  revisions: [],
  contributions: [],
  timeline: [],
};
const candidate = {
  candidateId: "candidate",
  initiativeId: initiative.initiativeId,
  name: "Test Candidate",
  sortOrder: 0,
  submittedByParticipantId: fixture.memberId,
  createdAt: now,
  updatedAt: now,
};
const app = express();
app.use(express.json());
app.use("/initiatives", publicChoiceCandidateRouter);
app.use("/public/initiatives", publicChoiceCandidatesByInitiativeRouter);
const server = createServer(app);

let baseUrl: string;
let token: string;

before(async () => {
  // Keep the repository path real while preventing any database connection.
  mock.method(MongoClient, "connect", async () => new MongoClient("mongodb://127.0.0.1:1"));
  setAuthUserLookupOverrideForTests(async () => fixture);
  token = createAccessToken({
    sub: fixture.userId,
    memberId: fixture.memberId,
    role: fixture.role,
    displayName: fixture.displayName,
    email: fixture.email,
  });
  createInitiative(initiative);
  createInitiative({ ...initiative, initiativeId: "standard", lifecycleProfile: "STANDARD" });
  createInitiative({ ...initiative, initiativeId: "blocked", administrativelyBlocked: true });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  setAuthUserLookupOverrideForTests(null);
  await disconnectMongoClient();
  mock.restoreAll();
  if (server.listening) {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

function request(
  method: string,
  path: string,
  body?: object,
  authenticated = method !== "GET",
) {
  return fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(authenticated ? { Authorization: `Bearer ${token}` } : {}),
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function assertFailure(
  response: Response,
  status: number,
  code: string,
  message: string,
) {
  assert.equal(response.status, status);
  assert.deepEqual(await response.json(), {
    success: false,
    data: null,
    meta: { code },
    links: {},
    message,
  });
}

const roster = "/initiatives/election/candidates";
const candidatePath = `${roster}/candidate`;

test("returns only typed validation, availability, limit and access responses", async (t) => {
  t.mock.method(memberReadService, "getMemberById", async () => null);
  const list = t.mock.method(FindCursor.prototype, "toArray", async () => []);
  const find = t.mock.method(Collection.prototype, "findOne", async () => candidate);

  await assertFailure(await request("GET", "/public/initiatives/blocked/candidates"),
    404, "INITIATIVE_NOT_FOUND", "Initiative not found.");
  await assertFailure(await request("GET", "/public/initiatives/standard/candidates"),
    400, "PUBLIC_CHOICE_CANDIDATES_UNAVAILABLE", "Candidates are only available on Public Choice initiatives.");
  assert.equal((await request("POST", roster, { name: "Ada" }, false)).status, 401);
  await assertFailure(await request("POST", roster, { name: " " }),
    400, "PUBLIC_CHOICE_CANDIDATE_NAME_REQUIRED", "Candidate name is required.");
  for (const [method, path] of [["POST", roster], ["PATCH", candidatePath]]) {
    await assertFailure(await request(method, path, { name: "Ada", campaignPageUrl: "file:///test" }),
      400, "PUBLIC_CHOICE_INFORMATION_PAGE_URL_INVALID", "Information page must be a valid http or https URL.");
  }

  const blockedRoster = "/initiatives/blocked/candidates";
  await assertFailure(await request("POST", blockedRoster, { name: "Ada" }),
    400, "PUBLIC_CHOICE_ELECTION_BLOCKED", "This election has been blocked by an administrator. Please contact the administrator.");
  await assertFailure(await request("PATCH", `${blockedRoster}/candidate`, { name: "Ada" }),
    403, "PUBLIC_CHOICE_ELECTION_BLOCKED", "This election has been blocked by an administrator. Please contact the administrator.");

  find.mock.mockImplementation(async () => ({ ...candidate, submittedByParticipantId: "someone-else" }));
  await assertFailure(await request("DELETE", candidatePath),
    403, "PUBLIC_CHOICE_CANDIDATE_FORBIDDEN", "You do not have access to modify this candidate.");
  find.mock.mockImplementation(async () => ({ ...candidate, administrativelyBlocked: true }));
  await assertFailure(await request("PATCH", candidatePath, { name: "Ada" }),
    403, "PUBLIC_CHOICE_CANDIDATE_BLOCKED", "This candidate has been blocked by an administrator. Please contact the administrator.");
  find.mock.mockImplementation(async () => ({ ...candidate, initiativeId: "another-election" }));
  await assertFailure(await request("DELETE", candidatePath),
    404, "PUBLIC_CHOICE_CANDIDATE_NOT_FOUND", "Candidate not found.");

  list.mock.mockImplementation(async () => Array.from({ length: PUBLIC_CHOICE_MAX_CANDIDATES }, () => candidate));
  await assertFailure(await request("POST", roster, { name: "Ada" }),
    409, "PUBLIC_CHOICE_CANDIDATE_LIMIT_REACHED", "This election has reached the maximum of 20 candidates.");
});

test("returns the vote-safety conflict without deleting the candidate", async (t) => {
  t.mock.method(memberReadService, "getMemberById", async () => null);
  t.mock.method(Collection.prototype, "findOne", async () => candidate);
  t.mock.method(Collection.prototype, "findOneAndUpdate", async () => candidate);
  t.mock.method(ClientSession.prototype, "withTransaction", async function (this: ClientSession, callback) {
    return callback(this);
  });
  const voteCount = t.mock.method(Collection.prototype, "countDocuments", async () => 1);
  const deleteCandidate = t.mock.method(Collection.prototype, "deleteOne", async () => ({ deletedCount: 1 }));

  await assertFailure(await request("DELETE", candidatePath), 409, "PUBLIC_CHOICE_CANDIDATE_HAS_VOTES",
    "This candidate cannot be deleted after voting has started. Contact the election author or administrator.");
  assert.equal(voteCount.mock.callCount(), 1);
  assert.equal(deleteCandidate.mock.callCount(), 0);
});

test("logs but never returns dependency failures that resemble expected messages", async (t) => {
  t.mock.method(memberReadService, "getMemberById", async () => null);
  const log = t.mock.method(logger, "error", () => {});
  const diagnostics = [
    new Error("Initiative not found."),
    new Error("This election has reached the maximum of 20 candidates."),
    new Error("You do not have access to modify this candidate."),
    "This candidate already has votes: synthetic dependency diagnostic",
  ];
  const list = t.mock.method(FindCursor.prototype, "toArray", async () => []);
  const find = t.mock.method(Collection.prototype, "findOne", async () => candidate);
  const requests = [
    ["GET", `/public${roster}`],
    ["POST", roster, { name: "Ada" }],
    ["PATCH", candidatePath, { name: "Ada" }],
    ["DELETE", candidatePath],
  ] as const;
  for (const [index, [method, path, body]] of requests.entries()) {
    const reject = async () => { throw diagnostics[index]; };
    list.mock.mockImplementation(reject);
    find.mock.mockImplementation(reject);
    await assertFailure(await request(method, path, body),
      500, "INTERNAL_ERROR", "Something went wrong. Please try again.");
  }
  assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args[1]?.operation), [
    "public_choice_candidate.list", "public_choice_candidate.create",
    "public_choice_candidate.update", "public_choice_candidate.delete",
  ]);
  assert.match(JSON.stringify(log.mock.calls[3]?.arguments[1]), /synthetic dependency diagnostic/);
});

test("keeps the roster public when identity lookup fails and sanitizes the same failure on writes", async (t) => {
  t.mock.method(memberReadService, "getMemberById", async () => {
    throw new AuthPersistenceUnavailableError("synthetic identity diagnostic");
  });
  t.mock.method(FindCursor.prototype, "toArray", async () => [candidate]);
  const log = t.mock.method(logger, "error", () => {});

  const response = await request("GET", `/public${roster}`, undefined, true);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).data.candidates[0].viewerCanManage, undefined);
  await assertFailure(await request("POST", roster, { name: "Ada" }),
    503, "SERVICE_UNAVAILABLE", "This service is temporarily unavailable. Please try again.");
  assert.match(JSON.stringify(log.mock.calls[0]?.arguments[1]), /synthetic identity diagnostic/);
});
