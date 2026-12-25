import assert from "node:assert/strict";
import { it } from "node:test";

import { AdministrationForbiddenError } from "../../../src/modules/administration/administration.errors.js";
import { createActivationStatusReconciliation } from "../../../src/modules/language/language-localization-activation/activation-status-reconciliation.js";
import { now, statusFixture } from "./activation-status-test-fixtures.js";

const input = { actorUserId: "admin", languageId: "uk-id" };
type Dependencies = Parameters<typeof createActivationStatusReconciliation>[0];
function setup(overrides: Partial<Dependencies> = {}) {
  const fixture = statusFixture("uk");
  let time = Date.parse(now);
  let job = fixture.job;
  let revision = 1;
  let writes = 0;
  let ct = { state: "complete" as const, basis: "ct:v1", reason: "" };
  let plp: Awaited<ReturnType<Dependencies["readContent"]>>["plp"] = { state: "complete", basis: "plp:v1", reason: "", required: [] };
  let active = false;
  const api = createActivationStatusReconciliation({
    authorize: async (actorUserId) => {
      if (actorUserId !== "admin") throw new AdministrationForbiddenError();
      return { record: fixture.record, participantId: "admin-participant" };
    },
    readTarget: async () => ({ job, revision, active }),
    inspectCatalog: async () => ({ state: "available", epoch: 5 }),
    readVocabulary: async () => true,
    readContent: async () => ({ ct, plp }),
    scheduled: () => false,
    enabled: () => true,
    now: () => time,
    commit: async () => {
      writes += 1;
      job = { ...job, status: "completed" };
      return true;
    },
    ...overrides,
  });
  return {
    api, get writes() { return writes; }, get job() { return job; },
    advance(ms: number) { time += ms; },
    revise() { revision += 1; },
    replaceGeneration() { job = { ...job, jobId: "uk-2", generation: 2 }; },
    changeCtBasis() { ct = { ...ct, basis: "ct:v2" }; },
    setPlp(evidence: typeof plp) { plp = evidence; },
    setActive() { active = true; },
  };
}

it("offers an explicit status-only update for complete evidence despite historical activation counters", async () => {
  const { api, job } = setup();
  const preview = await api.preview(input);
  assert.equal(preview.state, "ready");
  assert.ok(preview.token);
  assert.equal(job.status, "running");
  assert.equal((await api.apply({ ...input, token: preview.token })).state, "completed");
  assert.equal((await api.preview(input)).state, "completed");
  assert.equal((await api.apply({ ...input, token: preview.token })).state, "concurrent");
});

it("distinguishes gaps, incomplete evidence, occupied catalog and active or scheduled execution", async () => {
  for (const explanation of [
    { state: "gap", basis: "", reason: "A required PLP snapshot is missing." },
    { state: "insufficient", basis: "", reason: "A required CT scope is unmeasured." },
    { state: "active", basis: "", reason: "Required PLP work is running." },
  ] as const) {
    const test = setup();
    test.setPlp({ ...explanation, required: [] });
    const preview = await test.api.preview(input);
    assert.equal(preview.state, explanation.state);
    assert.equal(preview.reason, explanation.reason);
    assert.equal(preview.token, undefined);
  }
  const test = setup();
  const preview = await test.api.preview(input);
  test.setActive();
  assert.equal((await test.api.apply({ ...input, token: preview.token })).state, "active");
  assert.equal(test.writes, 0);
  assert.equal((await setup({ scheduled: () => true }).api.preview(input)).state, "active");
  assert.equal((await setup({ inspectCatalog: async () => ({ state: "activation_owned" }) }).api.preview(input)).state, "active");
  assert.equal((await setup({ enabled: () => false }).api.preview(input)).state, "insufficient");
});

it("rejects expired evidence, new source evidence, changed record revision and changed generation", async () => {
  for (const change of [
    (test: ReturnType<typeof setup>) => test.advance(120_000),
    (test: ReturnType<typeof setup>) => test.changeCtBasis(),
    (test: ReturnType<typeof setup>) => test.revise(),
    (test: ReturnType<typeof setup>) => test.replaceGeneration(),
  ]) {
    const test = setup();
    const preview = await test.api.preview(input);
    change(test);
    assert.equal((await test.api.apply({ ...input, token: preview.token })).state, "concurrent");
    assert.equal(test.writes, 0);
  }
});

it("makes confirmation single-use and rechecks authorization", async () => {
  const test = setup();
  const preview = await test.api.preview(input);
  await assert.rejects(test.api.apply({ ...input, actorUserId: "member", token: preview.token }), AdministrationForbiddenError);
  const concurrent = await Promise.all([0, 1].map(() => test.api.apply({ ...input, token: preview.token })));
  assert.deepEqual(concurrent.map((item) => item.state).sort(), ["completed", "concurrent"]);
  assert.equal(test.writes, 1);
});
