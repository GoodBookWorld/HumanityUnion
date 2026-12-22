import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { after, before, beforeEach, describe, it, mock } from "node:test";

import express from "express";
import { MongoNetworkError } from "mongodb";

import { setAuthUserLookupOverrideForTests } from "../../../src/modules/auth/auth-active-account-gate.js";
import { createAccessToken } from "../../../src/modules/auth/auth-tokens.js";
import { setFindAuthUserByIdForTests } from "../../../src/modules/auth/auth-user.repository.js";
import type { AuthUserRecord } from "../../../src/modules/auth/auth-user.types.js";
import {
  DirectMessagingAccessDeniedError,
  DirectMessagingBlockedError,
  DirectMessagingConversationNotFoundError,
  DirectMessagingPersistenceError,
  DirectMessagingPersistenceUnavailableError,
} from "../../../src/modules/direct-messaging/direct-messaging.errors.js";
import { directMessagingRouter } from "../../../src/modules/direct-messaging/direct-messaging.routes.js";
import { MAX_DIRECT_MESSAGE_LENGTH } from "../../../src/modules/direct-messaging/direct-messaging.validators.js";
import { memberReadService } from "../../../src/modules/member/application/member-read.service.js";
import { logger } from "../../../src/shared/observability/logger.js";

const diagnostic = "synthetic dependency diagnostic";
const fixture: AuthUserRecord = {
  userId: "dm-test-user",
  memberId: "dm-test-participant",
  displayName: "DM Test Participant",
  email: "participant@dm.test",
  passwordHash: "",
  role: "admin",
  status: "active",
  emailVerificationStatus: "verified",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};

const app = express();
app.use(express.json(), directMessagingRouter);
const server = createServer(app);

let baseUrl: string;
let token: string;

async function assertFailure(
  path: string,
  body: object | undefined,
  status: number,
  code: string,
  message: string,
) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.equal(response.status, status);
  assert.deepEqual(await response.json(), {
    success: false,
    data: null,
    meta: { code },
    links: {},
    message,
  });
}

describe("Direct Messaging HTTP failure handling", () => {
  before(async () => {
    mock.method(memberReadService, "getMemberById", async () => null);
    token = createAccessToken({
      sub: fixture.userId,
      memberId: fixture.memberId,
      role: fixture.role,
      displayName: fixture.displayName,
      email: fixture.email,
    });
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

  after(async () => {
    setAuthUserLookupOverrideForTests(null);
    setFindAuthUserByIdForTests(null);
    mock.restoreAll();
    if (server.listening) {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });

  it("keeps target, cursor, and message-text validation at 400 with stable codes", async () => {
    await assertFailure("/conversations", {}, 400, "DIRECT_MESSAGING_TARGET_REQUIRED",
      "publicName or participantId is required.");
    await assertFailure("/conversations/example/messages", undefined, 400, "DIRECT_MESSAGING_CURSOR_REQUIRED",
      "before is required.");
    for (const body of [{}, { text: "  \n " }]) {
      await assertFailure("/conversations/example/messages", body, 400, "DIRECT_MESSAGE_TEXT_REQUIRED",
        "Message text is required.");
    }
    await assertFailure("/conversations/example/messages", { text: "a".repeat(MAX_DIRECT_MESSAGE_LENGTH + 1) },
      400, "DIRECT_MESSAGE_TOO_LONG", `Message must be at most ${MAX_DIRECT_MESSAGE_LENGTH} characters.`);
  });

  it("keeps the expected email verification failure actionable", async () => {
    setFindAuthUserByIdForTests(async () => ({ ...fixture, emailVerificationStatus: "pending" }));
    await assertFailure("/conversations", { participantId: "recipient" }, 403, "DIRECT_MESSAGING_EMAIL_UNVERIFIED",
      "Confirm your email address before taking this action.");
  });

  it("uses fixed messages for typed 403/404 outcomes without copying diagnostic text", async () => {
    const typedFailures = [
      [new DirectMessagingBlockedError(diagnostic), 403, "DIRECT_MESSAGING_BLOCKED",
        "Messaging is not available for this Participant."],
      [new DirectMessagingAccessDeniedError(diagnostic), 403, "DIRECT_MESSAGING_ACCESS_DENIED",
        "You do not have access to this conversation."],
      [new DirectMessagingConversationNotFoundError(diagnostic), 404, "DIRECT_MESSAGING_CONVERSATION_NOT_FOUND",
        "Conversation not found."],
    ] as const;
    for (const [error, status, code, message] of typedFailures) {
      setFindAuthUserByIdForTests(async () => { throw error; });
      await assertFailure("/conversations/example/messages", { text: "A fixture message." }, status, code, message);
    }
  });

  it("handles both asynchronous participant gates and only treats trusted outages as 503", async (t) => {
    const log = t.mock.method(logger, "error", () => {});

    setFindAuthUserByIdForTests(async () => {
      throw new Error(`MongoDB is unavailable: ${diagnostic}`);
    });
    await assertFailure("/conversations", { participantId: "recipient" }, 500, "INTERNAL_ERROR",
      "Something went wrong. Please try again.");
    await assertFailure("/conversations/example/messages", { text: "A fixture message." }, 500, "INTERNAL_ERROR",
      "Something went wrong. Please try again.");

    for (const error of [
      new DirectMessagingPersistenceUnavailableError(diagnostic),
      new DirectMessagingPersistenceError("Synthetic wrapper", new MongoNetworkError(diagnostic)),
    ]) {
      setFindAuthUserByIdForTests(async () => { throw error; });
      await assertFailure("/conversations", { participantId: "recipient" }, 503, "SERVICE_UNAVAILABLE",
        "This service is temporarily unavailable. Please try again.");
    }

    setFindAuthUserByIdForTests(async () => { throw diagnostic; });
    await assertFailure("/conversations", { participantId: "recipient" }, 500, "INTERNAL_ERROR",
      "Something went wrong. Please try again.");

    assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args[1]?.operation), [
      "direct_messaging.open_conversation",
      "direct_messaging.send_message",
      "direct_messaging.open_conversation",
      "direct_messaging.open_conversation",
      "direct_messaging.open_conversation",
    ]);
  });
});
