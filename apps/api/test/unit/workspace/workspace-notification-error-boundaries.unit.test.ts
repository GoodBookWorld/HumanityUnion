import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import type { MemberNotification } from "@hu/types";
import type { Request, Response, Router } from "express";

import { isMongoConfigured } from "../../../src/infrastructure/mongodb/mongo-config.js";
import { setAuthUserLookupOverrideForTests } from "../../../src/modules/auth/auth-active-account-gate.js";
import { createAccessToken } from "../../../src/modules/auth/auth-tokens.js";
import { AuthenticationRequiredError, AuthPersistenceUnavailableError } from "../../../src/modules/auth/auth.errors.js";
import type { AuthUserRecord } from "../../../src/modules/auth/auth-user.types.js";
import { memberReadService } from "../../../src/modules/member/application/member-read.service.js";
import notificationRouter from "../../../src/modules/notifications/notification.routes.js";
import { notificationPersistenceForTests } from "../../../src/modules/notifications/notification.service.js";
import workspaceHomeRouter from "../../../src/modules/workspace-home/workspace-home.routes.js";
import workspaceRouter from "../../../src/modules/workspace/api/workspace.routes.js";
import type { ApiResponse } from "../../../src/shared/http-response.js";
import { logger, type LogFields } from "../../../src/shared/observability/logger.js";

const date = "2026-01-01T00:00:00.000Z";
const user: AuthUserRecord = {
  userId: "workspace-error-test-user",
  memberId: "workspace-error-test-member",
  role: "member",
  displayName: "Test Member",
  email: "workspace-error-test@example.test",
  emailVerificationStatus: "verified",
  passwordHash: "fixture",
  status: "active",
  createdAt: date,
  updatedAt: date,
};
const notification: MemberNotification = {
  notificationId: "test-notification",
  recipientUserId: user.userId,
  recipientProfileId: user.memberId,
  eventType: "initiative_published",
  relatedEntityType: "initiative",
  relatedEntityId: "test-initiative",
  relatedUrl: "/initiatives/public/test-initiative",
  title: "Test notification",
  message: "An initiative was published.",
  priority: "normal",
  status: "unread",
  createdAt: date,
};

function discardLog(_message: string, _fields?: LogFields): void {}

// Run actual Express routing and auth middleware without binding a socket.
function request(router: Router, method: string, url: string, authenticated = true) {
  const token = authenticated ? createAccessToken({
    sub: user.userId,
    memberId: user.memberId,
    role: user.role,
    email: user.email,
    displayName: user.displayName,
  }) : null;

  return new Promise<{ status: number; body: ApiResponse }>((resolve, reject) => {
    let status = 200;
    const req = {
      method,
      url,
      path: url,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      query: {},
    } as Request;
    const res = {
      status(code: number) {
        status = code;
        return this;
      },
      json(body: ApiResponse) {
        resolve({ status, body });
        return this;
      },
    } as Response;

    router(req, res, (error?: unknown) => reject(error ?? new Error(`Route not found: ${url}`)));
  });
}

describe("Workspace and Notifications participant error boundaries", () => {
  beforeEach(() => {
    setAuthUserLookupOverrideForTests(async () => user);
  });

  afterEach(() => {
    setAuthUserLookupOverrideForTests(null);
  });

  it("preserves the three expected notification failures with stable codes", async (t) => {
    t.mock.method(notificationPersistenceForTests, "findById", async (id: string) => {
      if (id === "missing") return null;
      if (id === "other") return { ...notification, recipientUserId: "other-user" };
      return notification;
    });

    const cases = [
      { method: "POST", path: "/missing/read", status: 404, code: "NOTIFICATION_NOT_FOUND", message: "Notification not found." },
      { method: "POST", path: "/other/archive", status: 403, code: "NOTIFICATION_FORBIDDEN", message: "You do not have access to this notification." },
      { method: "DELETE", path: "/test-notification", status: 400, code: "NOTIFICATION_NOT_ARCHIVED", message: "Only an archived notification can be deleted." },
    ];

    for (const { method, path, status, code, message } of cases) {
      assert.deepEqual(await request(notificationRouter, method, path), {
        status,
        body: { success: false, data: null, meta: { code }, links: {}, message },
      });
    }
  });

  it("returns generic 500s and logs unexpected notification dependency failures", async (t) => {
    const internalMessage = "Notification not found in fixture database lookup";
    const fail = async () => { throw new Error(internalMessage); };
    const log = t.mock.method(logger, "error", discardLog);

    t.mock.method(notificationPersistenceForTests, "list", fail);
    t.mock.method(notificationPersistenceForTests, "countByUserId", fail);
    t.mock.method(notificationPersistenceForTests, "deleteArchivedByUserId", fail);
    t.mock.method(notificationPersistenceForTests, "findById", fail);

    const routes = [
      ["GET", "/mine", "notifications.list"],
      ["GET", "/unread-count", "notifications.unread_count"],
      ["POST", "/read-all", "notifications.mark_all_read"],
      ["DELETE", "/archive", "notifications.clear_archive"],
      ["POST", "/test-notification/read", "notifications.mark_read"],
      ["POST", "/test-notification/archive", "notifications.archive"],
      ["DELETE", "/test-notification", "notifications.delete"],
    ];

    for (const [method, path, operation] of routes) {
      const { status, body } = await request(notificationRouter, method, path);
      assert.equal(status, 500);
      assert.equal(body.success, false);
      assert.equal(body.meta.code, "INTERNAL_ERROR");
      assert.ok(!JSON.stringify(body).includes(internalMessage));
      const call = log.mock.calls.at(-1);
      assert.equal(call?.arguments[0], "http.request_failed");
      assert.equal(call?.arguments[1]?.operation, operation);
      assert.match(JSON.stringify(call?.arguments[1]?.error), /fixture database lookup/);
    }
    assert.equal(log.mock.callCount(), routes.length);
  });

  it("preserves the workspace overview 401 without a session", async (t) => {
    const previousFallback = process.env.AUTH_BOOTSTRAP_FALLBACK;
    process.env.AUTH_BOOTSTRAP_FALLBACK = "false";
    t.after(() => {
      if (previousFallback === undefined) delete process.env.AUTH_BOOTSTRAP_FALLBACK;
      else process.env.AUTH_BOOTSTRAP_FALLBACK = previousFallback;
    });
    const { status, body } = await request(workspaceRouter, "GET", "/", false);
    assert.equal(status, 401);
    assert.equal(body.meta.code, "AUTHENTICATION_REQUIRED");
    assert.equal(body.message, "Authentication required.");
  });

  it("returns a logged, safe 503 for unavailable workspace persistence", {
    skip: isMongoConfigured() && "requires disabled Mongo configuration",
  }, async (t) => {
    const log = t.mock.method(logger, "error", discardLog);
    const { status, body } = await request(workspaceRouter, "GET", "/");
    assert.equal(status, 503);
    assert.equal(body.meta.code, "SERVICE_UNAVAILABLE");
    assert.doesNotMatch(body.message, /persistence/);
    assert.equal(log.mock.calls[0]?.arguments[1]?.operation, "workspace.overview");
  });

  it("fails closed when the JWT account gate cannot read account state", async (t) => {
    const log = t.mock.method(logger, "error", discardLog);
    setAuthUserLookupOverrideForTests(async () => {
      throw new AuthPersistenceUnavailableError("Private account-store fixture trace");
    });
    for (const [method, path] of [["GET", "/mine"], ["POST", "/read-all"]] as const) {
      const { status, body } = await request(notificationRouter, method, path);
      assert.equal(status, 503);
      assert.equal(body.meta.code, "SERVICE_UNAVAILABLE");
      assert.doesNotMatch(JSON.stringify(body), /account-store fixture trace/);
    }
    assert.equal(log.mock.callCount(), 2);
    assert.match(JSON.stringify(log.mock.calls[0]?.arguments), /account-store fixture trace/);
  });

  it("distinguishes typed authentication failures from similar workspace home dependency errors", async (t) => {
    const internalMessage = "Authentication required. Fixture persistence trace";
    const log = t.mock.method(logger, "error", discardLog);
    const getMember = t.mock.method(memberReadService, "getMemberById", async () => {
      throw new AuthenticationRequiredError();
    });

    for (const [path, operation] of [["/home", "workspace.home"], ["/home/allies", "workspace.active_allies"]]) {
      getMember.mock.mockImplementation(async () => { throw new AuthenticationRequiredError(); });
      const expected = await request(workspaceHomeRouter, "GET", path);
      assert.equal(expected.status, 401);
      assert.equal(expected.body.meta.code, "AUTHENTICATION_REQUIRED");
      assert.equal(expected.body.message, "Authentication required.");

      getMember.mock.mockImplementation(async () => { throw new Error(internalMessage); });
      const unexpected = await request(workspaceHomeRouter, "GET", path);
      assert.equal(unexpected.status, 500);
      assert.equal(unexpected.body.meta.code, "INTERNAL_ERROR");
      assert.ok(!JSON.stringify(unexpected.body).includes(internalMessage));
      const call = log.mock.calls.at(-1);
      assert.equal(call?.arguments[1]?.operation, operation);
      assert.match(JSON.stringify(call?.arguments[1]?.error), /Fixture persistence trace/);
    }
    assert.equal(log.mock.callCount(), 2);
  });
});
