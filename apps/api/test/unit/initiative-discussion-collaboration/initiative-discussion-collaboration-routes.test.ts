import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";

import express from "express";
import { Collection, FindCursor, MongoClient } from "mongodb";

import type { AuthUserRecord } from "../../../src/modules/auth/auth-user.types.js";

process.env.INITIATIVE_PERSISTENCE = "memory";
process.env.INITIATIVE_BOOTSTRAP_SEED = "false";
process.env.NODE_TEST_ENV = "true";
process.env.MONGODB_URI = "mongodb://127.0.0.1:1";
process.env.MONGODB_DATABASE = "hu_discussion_collaboration_route_unit_test";

const { disconnectMongoClient } = await import("../../../src/infrastructure/mongodb/mongo-connection.js");
const { setAuthUserLookupOverrideForTests } = await import("../../../src/modules/auth/auth-active-account-gate.js");
const { AuthPersistenceUnavailableError } = await import("../../../src/modules/auth/auth.errors.js");
const { createAccessToken } = await import("../../../src/modules/auth/auth-tokens.js");
const { setFindAuthUserByIdForTests } = await import("../../../src/modules/auth/auth-user.repository.js");
const { initiativeDiscussionCollaborationRouter } = await import(
  "../../../src/modules/initiative-discussion-collaboration/initiative-discussion-collaboration.routes.js"
);
const { initiativeCommentRouter } = await import("../../../src/modules/initiative-comments/initiative-comment.routes.js");
const { createInitiative } = await import("../../../src/modules/initiatives/initiative.store.js");
const { memberReadService } = await import("../../../src/modules/member/application/member-read.service.js");
const { logger } = await import("../../../src/shared/observability/logger.js");

const timestamp = "2026-01-01T00:00:00Z";
const fixture: AuthUserRecord = {
  userId: "discussion-test-user",
  memberId: "discussion-test-participant",
  displayName: "Discussion Test Participant",
  email: "participant@discussion.test",
  passwordHash: "",
  role: "admin",
  status: "active",
  emailVerificationStatus: "verified",
  createdAt: timestamp,
  updatedAt: timestamp,
};
const diagnostic = "synthetic dependency diagnostic: record not found; already an Ally";
const prefix = "/api/v1/public/initiatives";
const app = express();
app.use(prefix, express.json(), initiativeDiscussionCollaborationRouter);
app.use(prefix, initiativeCommentRouter);
const server = createServer(app);

let baseUrl: string;
let token: string;

function request(path: string, body?: object, authenticated = true) {
  return fetch(`${baseUrl}${prefix}${path}`, {
    method: body === undefined ? "GET" : "POST",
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
  code: string | null,
  message: string,
) {
  assert.equal(response.status, status);
  assert.deepEqual(await response.json(), {
    success: false,
    data: null,
    meta: code ? { code } : {},
    links: {},
    message,
  });
}

describe("Public Initiative discussion collaboration HTTP failures", () => {
  before(async () => {
    mock.method(memberReadService, "getMemberById", async () => null);
    // Keep the real repository/route wiring while never opening a Mongo connection.
    mock.method(MongoClient, "connect", async () => new MongoClient("mongodb://127.0.0.1:1"));
    token = createAccessToken({
      sub: fixture.userId,
      memberId: fixture.memberId,
      role: fixture.role,
      displayName: fixture.displayName,
      email: fixture.email,
    });
    for (const [initiativeId, stewardId] of [["owned", fixture.memberId], ["other", "other-steward"]]) {
      createInitiative({
        initiativeId, stewardId, title: "Test initiative", description: "Test initiative",
        status: "completed", lifecyclePhase: "projected", visibility: { policy: "public" },
        createdAt: timestamp, updatedAt: timestamp, revisions: [], contributions: [], timeline: [],
        metadata: { category: "Environment", tags: [], region: "BC", language: "en", activityArea: "Environment", communitySlug: "test" },
      });
    }

    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  beforeEach(() => {
    setAuthUserLookupOverrideForTests(async () => fixture);
    setFindAuthUserByIdForTests(async () => fixture);
  });

  afterEach(() => { process.env.NODE_TEST_ENV = "true"; });

  after(async () => {
    setAuthUserLookupOverrideForTests(null);
    setFindAuthUserByIdForTests(null);
    mock.restoreAll();
    await disconnectMongoClient();
    if (server.listening) {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });

  it("uses explicit comment eligibility codes and logs dependency failures instead of reporting cooldown", async (t) => {
    const log = t.mock.method(logger, "error", () => {});
    setFindAuthUserByIdForTests(async () => ({ ...fixture, emailVerificationStatus: "pending" }));
    await assertFailure(await request("/other/comments", { body: "A fixture comment" }),
      403, "EMAIL_VERIFICATION_REQUIRED", "Confirm your email address before posting comments.");

    setFindAuthUserByIdForTests(async () => { throw new Error(diagnostic); });
    await assertFailure(await request("/other/comments", { body: "A fixture comment" }),
      500, "INTERNAL_ERROR", "Something went wrong. Please try again.");
    assert.match(JSON.stringify(log.mock.calls[0]?.arguments), /initiative_comment\.post.*synthetic dependency diagnostic/);
  });

  it("preserves authentication, route-only eligibility, and response validation", async () => {
    await assertFailure(await request("/other/collaboration-interest", {}, false), 401, null,
      "Authentication required.");
    setAuthUserLookupOverrideForTests(async () => null);
    await assertFailure(await request("/other/collaboration-interest", {}), 403, "ACCOUNT_ACCESS_SUSPENDED",
      "Your account access is suspended.");
    setAuthUserLookupOverrideForTests(async () => fixture);

    setFindAuthUserByIdForTests(async () => null);
    await assertFailure(await request("/other/collaboration-interest", {}), 403, "COLLABORATION_ACCOUNT_RESTRICTED",
      "Your account is restricted and cannot take this action.");
    setFindAuthUserByIdForTests(async () => ({ ...fixture, emailVerificationStatus: "pending" }));
    await assertFailure(await request("/other/collaboration-interest", {}), 403, "EMAIL_VERIFICATION_REQUIRED",
      "Confirm your email address before taking this action.");
    // The response routes still do not apply the extra email-eligibility gate.
    await assertFailure(await request("/other/allies-invitation/respond", {}), 400, "COLLABORATION_RESPONSE_INVALID",
      "response must be accept or decline.");
    await assertFailure(await request("/owned/collaboration-interest/target/respond", { response: "invalid" }),
      400, "COLLABORATION_RESPONSE_INVALID", "response must be accept or decline.");
    await assertFailure(await request("/other/collaboration-interest/target/respond", { response: "accept" }),
      403, "COLLABORATION_REVIEW_FORBIDDEN", "You do not have access to review collaboration requests for this initiative.");
  });

  it("preserves known 400, 403, 404 and 409 service outcomes", async (t) => {
    await assertFailure(await request("/owned/collaboration-interest", {}), 403, "COLLABORATION_SELF_REQUEST",
      "Initiative Authors cannot request collaboration on their own initiative.");
    await assertFailure(await request("/missing/comments/comment/proposal-candidate", {}), 404, "INITIATIVE_NOT_FOUND",
      "Initiative not found.");
    await assertFailure(await request("/missing/collaboration-participants", undefined, false), 404, "INITIATIVE_NOT_FOUND",
      "Initiative not found.");
    await assertFailure(await request("/missing/active-allies-team", undefined, false), 404, "INITIATIVE_NOT_FOUND",
      "Initiative not found.");

    const allyLookup = t.mock.method(Collection.prototype, "findOne", async () => null);
    await assertFailure(await request("/other/allies-invitation/respond", { response: "accept" }),
      400, "COLLABORATION_INVITATION_NOT_PENDING", "No pending Allies invitation found for this initiative.");
    await assertFailure(await request("/owned/collaboration-interest/target/respond", { response: "decline" }),
      404, "COLLABORATION_REQUEST_NOT_FOUND", "Collaboration request not found for this participant.");

    allyLookup.mock.mockImplementation(async () => ({
      initiativeId: "other", participantId: fixture.memberId, status: "active",
      requestedByParticipantId: "other-steward", createdAt: timestamp, updatedAt: timestamp,
    }));
    await assertFailure(await request("/other/collaboration-interest", {}), 409, "COLLABORATION_RELATIONSHIP_EXISTS",
      "You already have an active collaboration relationship for this initiative.");
  });

  it("logs diagnostics and sanitizes unexpected gate and identity failures", async (t) => {
    const log = t.mock.method(logger, "error", () => {});

    setFindAuthUserByIdForTests(async () => { throw new Error(diagnostic); });
    const eligibilityActions = [
      "/other/collaboration-interest", "/other/comments/comment/proposal-candidate", "/other/comments/comment/allies-invitation",
    ];
    for (const path of eligibilityActions) {
      await assertFailure(await request(path, {}), 500, "INTERNAL_ERROR", "Something went wrong. Please try again.");
    }

    t.mock.method(memberReadService, "getMemberById", async () => { throw "Initiative not found."; });
    await assertFailure(await request("/other/allies-invitation/respond", { response: "accept" }),
      500, "INTERNAL_ERROR", "Something went wrong. Please try again.");

    setFindAuthUserByIdForTests(async () => { throw new AuthPersistenceUnavailableError(diagnostic); });
    await assertFailure(await request("/other/collaboration-interest", {}), 503, "SERVICE_UNAVAILABLE",
      "This service is temporarily unavailable. Please try again.");
    assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args[1]?.operation), [
      "initiative_discussion_collaboration.express_interest",
      "initiative_discussion_collaboration.create_proposal_candidate",
      "initiative_discussion_collaboration.invite_to_allies",
      "initiative_discussion_collaboration.respond_to_allies_invitation",
      "initiative_discussion_collaboration.express_interest",
    ]);
    assert.match(JSON.stringify(log.mock.calls[0]?.arguments[1]), /synthetic dependency diagnostic/);
  });

  it("sanitizes public read failures even when a dependency repeats an exact business error message", async (t) => {
    // Exercise the real active-Allies read path, which skips Mongo in NODE_TEST_ENV.
    process.env.NODE_TEST_ENV = "false";
    const log = t.mock.method(logger, "error", () => {});
    t.mock.method(Collection.prototype, "find", () => { throw new Error("Initiative not found."); });
    for (const path of ["/other/allies", "/other/collaboration-participants", "/other/active-allies-team"]) {
      await assertFailure(await request(path, undefined, false), 500, "INTERNAL_ERROR", "Something went wrong. Please try again.");
    }
    assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args[1]?.operation), [
      "initiative_discussion_collaboration.list_allies",
      "initiative_discussion_collaboration.list_participants",
      "initiative_discussion_collaboration.get_active_allies_team",
    ]);
  });

  it("keeps the active Allies read public without requiring an initiative to exist", async (t) => {
    process.env.NODE_TEST_ENV = "false";
    t.mock.method(FindCursor.prototype, "toArray", async () => []);
    const response = await request("/missing/allies", undefined, false);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data, { allies: [] });
  });
});
