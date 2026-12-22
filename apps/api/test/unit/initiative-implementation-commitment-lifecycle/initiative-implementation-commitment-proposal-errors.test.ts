import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";

import type { InitiativeImplementationCommitment } from "@hu/types";
import type { Request, Response } from "express";

import { setAuthUserLookupOverrideForTests } from "../../../src/modules/auth/auth-active-account-gate.js";
import { createAccessToken } from "../../../src/modules/auth/auth-tokens.js";
import type { AuthUserRecord } from "../../../src/modules/auth/auth-user.types.js";
import router from "../../../src/modules/initiative-implementation-commitment-lifecycle/initiative-implementation-commitment-lifecycle.routes.js";
import {
  createCommitment,
  deleteCommitmentsByParticipantIdForTests,
  getCommitmentById,
} from "../../../src/modules/initiative-implementation-commitment/initiative-implementation-commitment.store.js";
import { memberReadService } from "../../../src/modules/member/application/member-read.service.js";
import type { ApiResponse } from "../../../src/shared/http-response.js";
import { logger, type LogFields } from "../../../src/shared/observability/logger.js";

const date = "2026-01-01T00:00:00.000Z";
const participant = "proposal-action-errors-participant";
const otherParticipant = "proposal-action-errors-other";
const user: AuthUserRecord = {
  userId: "proposal-action-errors-user",
  memberId: participant,
  role: "member",
  displayName: "Test Member",
  email: "proposal-action-errors@example.test",
  emailVerificationStatus: "verified",
  passwordHash: "fixture",
  status: "active",
  createdAt: date,
  updatedAt: date,
};

function fixture(overrides: Partial<InitiativeImplementationCommitment> = {}) {
  return createCommitment({
    commitmentId: randomUUID(),
    initiativeId: "proposal-action-errors-initiative",
    decisionId: "proposal-action-errors-decision",
    participantId: participant,
    commitmentTitle: "Fixture commitment",
    commitmentSummary: "Fixture summary",
    commitmentScope: "action",
    status: "published",
    proposalStatus: "proposed",
    createdAt: date,
    updatedAt: date,
    ...overrides,
  });
}

const actions = ["accept", "decline"] as const;

// Exercise the real Express route and authentication middleware without opening a socket.
function request(action: typeof actions[number], commitmentId: string, authenticated = true) {
  const token = authenticated ? createAccessToken({
    sub: user.userId,
    memberId: user.memberId,
    role: user.role,
    email: user.email,
    displayName: user.displayName,
  }) : null;
  const url = `/commitments/${commitmentId}/${action}`;

  return new Promise<{ status: number; body: ApiResponse }>((resolve, reject) => {
    let status = 200;
    const req = {
      method: "POST",
      url,
      path: url,
      headers: token ? { authorization: `Bearer ${token}` } : {},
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

describe("Implementation Commitment proposal action error boundary", () => {
  beforeEach(() => {
    setAuthUserLookupOverrideForTests(async () => user);
  });

  afterEach(() => {
    setAuthUserLookupOverrideForTests(null);
    deleteCommitmentsByParticipantIdForTests(participant);
    deleteCommitmentsByParticipantIdForTests(otherParticipant);
  });

  it("requires authentication and does not change the proposal when no session resolves", async (t) => {
    const previousFallback = process.env.AUTH_BOOTSTRAP_FALLBACK;
    process.env.AUTH_BOOTSTRAP_FALLBACK = "false";
    t.after(() => {
      if (previousFallback === undefined) delete process.env.AUTH_BOOTSTRAP_FALLBACK;
      else process.env.AUTH_BOOTSTRAP_FALLBACK = previousFallback;
    });

    const { commitmentId } = fixture();
    for (const action of actions) {
      assert.deepEqual(await request(action, commitmentId, false), {
        status: 401,
        body: {
          success: false,
          data: null,
          meta: { code: "AUTHENTICATION_REQUIRED" },
          links: {},
          message: "Authentication required.",
        },
      });
    }
    assert.equal(getCommitmentById(commitmentId)?.proposalStatus, "proposed");
  });

  it("preserves success and gives the participant coded conflicts for resolved proposals", async () => {
    for (const [action, proposalStatus, code] of [
      ["accept", "accepted", "IMPLEMENTATION_COMMITMENT_ALREADY_ACCEPTED"],
      ["decline", "declined", "IMPLEMENTATION_COMMITMENT_ALREADY_DECLINED"],
    ] as const) {
      const { commitmentId } = fixture();
      const result = await request(action, commitmentId);
      assert.equal(result.status, 200);
      assert.equal(result.body.success, true);
      assert.equal(getCommitmentById(commitmentId)?.proposalStatus, proposalStatus);

      for (const nextAction of actions) {
        const conflict = await request(nextAction, commitmentId);
        assert.equal(conflict.status, 409);
        assert.deepEqual(conflict.body.meta, { code });
        assert.equal(conflict.body.data, null);
      }
      assert.deepEqual(getCommitmentById(commitmentId), result.body.data);
    }
  });

  it("returns safe not-found and forbidden failures without exposing proposal state", async () => {
    const other = fixture({
      participantId: otherParticipant,
      proposalStatus: "accepted",
      commitmentTitle: "private fixture detail",
    });
    for (const action of actions) {
      const missing = await request(action, randomUUID());
      assert.equal(missing.status, 404);
      assert.deepEqual(missing.body.meta, { code: "IMPLEMENTATION_COMMITMENT_NOT_FOUND" });

      assert.deepEqual(await request(action, other.commitmentId), {
        status: 403,
        body: {
          success: false,
          data: null,
          meta: { code: "IMPLEMENTATION_COMMITMENT_FORBIDDEN" },
          links: {},
          message: "You do not have access to this implementation commitment.",
        },
      });
    }
    assert.deepEqual(getCommitmentById(other.commitmentId), other);
  });

  it("returns distinct conflicts for an unavailable proposal and an unavailable transfer", async () => {
    const nonProposal = fixture({ proposalStatus: null });
    const unavailableTransfer = fixture({
      participantId: otherParticipant,
      pendingProposedParticipantId: participant,
      proposalStatus: "accepted",
      status: "withdrawn",
    });
    for (const action of actions) {
      const proposal = await request(action, nonProposal.commitmentId);
      assert.equal(proposal.status, 409);
      assert.deepEqual(proposal.body.meta, { code: "IMPLEMENTATION_COMMITMENT_PROPOSAL_UNAVAILABLE" });

      const transfer = await request(action, unavailableTransfer.commitmentId);
      assert.equal(transfer.status, 409);
      assert.deepEqual(transfer.body.meta, { code: "IMPLEMENTATION_COMMITMENT_TRANSFER_UNAVAILABLE" });
    }
    assert.deepEqual(getCommitmentById(nonProposal.commitmentId), nonProposal);
    assert.deepEqual(getCommitmentById(unavailableTransfer.commitmentId), unavailableTransfer);
  });

  it("logs dependency diagnostics and returns only a generic 500 across both routes", async (t) => {
    const diagnostic = "Implementation commitment not found in private fixture storage.";
    t.mock.method(memberReadService, "getMemberById", async () => {
      throw new Error(diagnostic);
    });
    const log = t.mock.method(logger, "error", (_message: string, _fields?: LogFields) => undefined);
    const proposal = fixture();

    for (const action of actions) {
      assert.deepEqual(await request(action, proposal.commitmentId), {
        status: 500,
        body: {
          success: false,
          data: null,
          meta: { code: "INTERNAL_ERROR" },
          links: {},
          message: "Something went wrong. Please try again.",
        },
      });
      const call = log.mock.calls.at(-1);
      assert.equal(call?.arguments[0], "http.request_failed");
      assert.equal(call?.arguments[1]?.operation, `implementation_commitment.${action}`);
      assert.ok(JSON.stringify(call?.arguments[1]?.error).includes(diagnostic));
    }
    assert.equal(log.mock.callCount(), actions.length);
    assert.deepEqual(getCommitmentById(proposal.commitmentId), proposal);
  });
});
