import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { Member } from "@hu/types";
import type { Request, Response } from "express";
import { bootstrapCollectiveDecision } from "../../../src/modules/collective-decision/bootstrap-collective-decision.js";
import { submitParticipantDecisionHandler } from "../../../src/modules/collective-decision/collective-decision.controller.js";
import { createDecision } from "../../../src/modules/collective-decision/collective-decision.store.js";
import { memberReadService } from "../../../src/modules/member/application/member-read.service.js";
import type { ApiResponse } from "../../../src/shared/http-response.js";
import { logger } from "../../../src/shared/observability/logger.js";

test("legacy ballots retain duplicate feedback without exposing member lookup failures", async (t) => {
  const memberLookup = t.mock.method(memberReadService, "getMemberById", async () => ({ status: "active" } as Member));
  const loggerMock = t.mock.method(logger, "error", () => {});
  const decision = await createDecision({
    ...structuredClone(bootstrapCollectiveDecision),
    decisionId: `legacy-ballot-${randomUUID()}`,
    status: "Active",
    participantDecisions: [],
  });
  const ballot = {
    participantDecisionId: randomUUID(),
    participantId: "legacy-participant-fixture",
    ballotId: decision.ballot.ballotId,
    selectedOptionIds: [decision.ballot.options[0]!.optionId],
    submittedAt: new Date().toISOString(),
    status: "submitted",
  };
  async function submit(body: unknown) {
    let status = 200;
    let envelope: ApiResponse | undefined;
    await submitParticipantDecisionHandler(
      { params: { decisionId: decision.decisionId }, body } as Request,
      {
        status(next: number) { status = next; return this; },
        json(value: ApiResponse) { envelope = value; return this; },
      } as Response,
    );
    assert.ok(envelope);
    return { status, envelope };
  }
  assert.equal((await submit(ballot)).status, 201);
  const duplicate = await submit({ ...ballot, participantDecisionId: randomUUID() });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.envelope.meta.code, "already_voted");
  assert.doesNotMatch(duplicate.envelope.message, /legacy-participant-fixture/);

  memberLookup.mock.mockImplementation(async () => { throw new Error("Member dependency unavailable: fixture-only"); });
  const failed = await submit(ballot);
  assert.equal(failed.status, 500);
  assert.equal(failed.envelope.meta.code, "INTERNAL_ERROR");
  assert.doesNotMatch(failed.envelope.message, /fixture-only/);
  assert.match(JSON.stringify(loggerMock.mock.calls[0]?.arguments), /fixture-only/);
});
