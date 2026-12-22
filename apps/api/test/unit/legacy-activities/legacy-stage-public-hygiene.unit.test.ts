import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import type { AddressInfo } from "node:net";
import { after, before, it } from "node:test";
import type { Server } from "node:http";
import express from "express";
import type { Initiative } from "@hu/types";

process.env.NODE_ENV = "test";
process.env.NODE_TEST_ENV = "true";
process.env.PLATFORM_MODE = "development";
process.env.INITIATIVE_PERSISTENCE = "memory";
process.env.INITIATIVE_BOOTSTRAP_SEED = "false";
process.env.LEGACY_BOOTSTRAP_SEED = "true";

const source = "../../../src/";
const { shouldSeedLegacyBootstrapFixtures } =
  await import("../../../src/config/legacy-bootstrap-fixtures.js");
const {
  getLegacyPublicInitiative,
  getPublicInitiativeForLegacyAnalysis,
  getPublicInitiativeForLegacyDecision,
  getPublicInitiativeForLegacyImplementation,
  getPublicInitiativeForLegacyCommitment,
} = await import("../../../src/shared/legacy-stage-public-access.js");
const initiatives = await import("../../../src/modules/initiatives/initiative.store.js");
const { sampleInitiative } = await import("../../../src/modules/initiatives/initiative.sample.js");
const decisions = await import("../../../src/modules/collective-decision/index.js");
const analyses = await import("../../../src/modules/collaborative-analysis/index.js");
const implementations = await import("../../../src/modules/implementation/index.js");
const commitments = await import("../../../src/modules/implementation-commitment/index.js");

const parentId = "initiative-legacy-hygiene";
const decisionId = "decision-legacy-hygiene";
const analysisId = "analysis-legacy-hygiene";
const publicParent: Initiative = {
  ...sampleInitiative,
  initiativeId: parentId,
  status: "discussion",
  lifecyclePhase: "projected",
  visibility: { policy: "public" },
  title: "Real legacy initiative",
};
let server: Server;
let base: string;

before(async () => {
  initiatives.createInitiative(publicParent);
  initiatives.createInitiative({ ...publicParent, initiativeId: sampleInitiative.initiativeId });
  await decisions.createDecision({
    ...decisions.bootstrapCollectiveDecision,
    decisionId,
    decisionSubjectId: parentId,
    participantDecisions: [],
  });
  analyses.createAnalysis({
    ...analyses.sampleCollaborativeAnalysis,
    analysisId,
    initiativeId: parentId,
    contributions: [],
    signals: [],
  });

  const app = express();
  app.use("/collective-decisions", decisions.collectiveDecisionRouter);
  app.use("/collaborative-analysis", analyses.collaborativeAnalysisRouter);
  app.use("/implementations", implementations.implementationRouter);
  app.use("/implementation-commitments", commitments.implementationCommitmentRouter);
  app.use("/public/collective-decisions", decisions.publicCollectiveDecisionRouter);
  app.use("/public/collaborative-analysis", analyses.publicCollaborativeAnalysisRouter);
  app.use("/public/implementations", implementations.publicImplementationRouter);
  app.use("/public/implementation-commitments", commitments.publicImplementationCommitmentRouter);
  app.use("/initiatives", decisions.initiativeCollectiveDecisionRouter);
  app.use("/initiatives", analyses.initiativeCollaborativeAnalysisRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

it("requires both explicit opt-in and a development or test runtime", () => {
  for (const [env, expected] of [
    [{}, false],
    [{ NODE_ENV: "development" }, false],
    [{ NODE_TEST_ENV: "true" }, false],
    [{ LEGACY_BOOTSTRAP_SEED: "true" }, false],
    [{ NODE_ENV: "development", LEGACY_BOOTSTRAP_SEED: "true" }, true],
    [{ NODE_ENV: "test", LEGACY_BOOTSTRAP_SEED: "1" }, true],
    [{ NODE_TEST_ENV: "true", LEGACY_BOOTSTRAP_SEED: "true" }, true],
    [{ PLATFORM_MODE: "development", LEGACY_BOOTSTRAP_SEED: "true" }, true],
    [{ NODE_ENV: "production", PLATFORM_MODE: "development", NODE_TEST_ENV: "true", LEGACY_BOOTSTRAP_SEED: "true" }, false],
    [{ PLATFORM_MODE: "production", NODE_ENV: "test", LEGACY_BOOTSTRAP_SEED: "true" }, false],
    [{ PLATFORM_MODE: "staging", NODE_ENV: "development", LEGACY_BOOTSTRAP_SEED: "true" }, false],
    [{ PLATFORM_MODE: "beta", NODE_ENV: "development", LEGACY_BOOTSTRAP_SEED: "true" }, false],
  ] as const) {
    assert.equal(shouldSeedLegacyBootstrapFixtures(env), expected, JSON.stringify(env));
  }
});

it("starts all four stores empty without opting in", () => {
  const storeModules = [
    ["collective-decision", "listDecisions"],
    ["collaborative-analysis", "listAnalyses"],
    ["implementation", "listImplementations"],
    ["implementation-commitment", "listImplementationCommitments"],
  ] as const;
  const probes = storeModules.map(([name, list]) => {
    const url = new URL(`${source}modules/${name}/${name}.store.ts`, import.meta.url);
    return `assert.deepEqual((await import(${JSON.stringify(url.href)})).${list}(), []);`;
  });
  execFileSync(process.execPath, [
    "--import", import.meta.resolve("tsx"),
    "--input-type=module", "--eval",
    ["import assert from 'node:assert/strict';", ...probes].join("\n"),
  ], {
    env: { ...process.env, LEGACY_BOOTSTRAP_SEED: "" },
  });
});

it("requires allowed child statuses and excludes exact fixture IDs, including on an eligible parent", () => {
  const decision = { ...decisions.bootstrapCollectiveDecision, decisionId, decisionSubjectId: parentId };
  const analysis = { ...analyses.sampleCollaborativeAnalysis, analysisId, initiativeId: parentId };
  const implementation = { ...implementations.bootstrapImplementation, implementationId: "implementation-real", initiativeId: parentId };
  const commitment = { ...commitments.bootstrapImplementationCommitment, implementationCommitmentId: "commitment-real", initiativeId: parentId };

  for (const status of ["Active", "Closed", "Completed", "Archived"] as const) {
    assert.ok(getPublicInitiativeForLegacyDecision({ ...decision, status }));
  }
  for (const status of ["Draft", "Scheduled", "Cancelled"] as const) {
    assert.equal(getPublicInitiativeForLegacyDecision({ ...decision, status }), null);
  }
  assert.equal(getPublicInitiativeForLegacyDecision({ ...decision, decisionSubjectType: "Policy" }), null);
  assert.equal(getPublicInitiativeForLegacyDecision({ ...decision, decisionId: decisions.bootstrapCollectiveDecision.decisionId }), null);

  for (const status of ["active", "requirements_met", "completed", "archived"] as const) {
    assert.ok(getPublicInitiativeForLegacyAnalysis({ ...analysis, status }));
  }
  assert.equal(getPublicInitiativeForLegacyAnalysis({ ...analysis, status: "not_started" }), null);
  assert.equal(getPublicInitiativeForLegacyAnalysis({ ...analysis, analysisId: analyses.sampleCollaborativeAnalysis.analysisId }), null);

  for (const status of ["Started", "InProgress", "Completed", "Archived"] as const) {
    assert.ok(getPublicInitiativeForLegacyImplementation({ ...implementation, status }));
  }
  assert.equal(getPublicInitiativeForLegacyImplementation({ ...implementation, status: "Planned" }), null);
  assert.equal(getPublicInitiativeForLegacyImplementation({ ...implementation, status: "Started", implementationId: implementations.bootstrapImplementation.implementationId }), null);

  for (const status of ["Active", "Completed", "Withdrawn", "Archived"] as const) {
    assert.ok(getPublicInitiativeForLegacyCommitment({ ...commitment, status }));
  }
  for (const status of ["Draft", "Submitted"] as const) {
    assert.equal(getPublicInitiativeForLegacyCommitment({ ...commitment, status }), null);
  }
  assert.equal(getPublicInitiativeForLegacyCommitment({ ...commitment, status: "Active", implementationCommitmentId: commitments.bootstrapImplementationCommitment.implementationCommitmentId }), null);
  assert.equal(getLegacyPublicInitiative(sampleInitiative.initiativeId), null);
});

it("keeps explicitly seeded fixtures out of public detail and Initiative relation routes", async () => {
  assert.ok(decisions.getDecision(decisions.bootstrapCollectiveDecision.decisionId));
  assert.ok(analyses.getAnalysisById(analyses.sampleCollaborativeAnalysis.analysisId));
  assert.ok(implementations.getImplementation(implementations.bootstrapImplementation.implementationId));
  assert.ok(commitments.getImplementationCommitment(commitments.bootstrapImplementationCommitment.implementationCommitmentId));

  for (const path of [
    `/collective-decisions/${decisions.bootstrapCollectiveDecision.decisionId}`,
    `/collaborative-analysis/${analyses.sampleCollaborativeAnalysis.analysisId}`,
    `/implementations/${implementations.bootstrapImplementation.implementationId}`,
    `/implementations/by-commitment/${commitments.bootstrapImplementationCommitment.implementationCommitmentId}`,
    `/implementation-commitments/${commitments.bootstrapImplementationCommitment.implementationCommitmentId}`,
    `/implementation-commitments/by-initiative/${sampleInitiative.initiativeId}`,
    `/public/collective-decisions/${decisions.bootstrapCollectiveDecision.decisionId}`,
    `/public/collaborative-analysis/${analyses.sampleCollaborativeAnalysis.analysisId}`,
    `/public/implementations/${implementations.bootstrapImplementation.implementationId}`,
    `/public/implementation-commitments/${commitments.bootstrapImplementationCommitment.implementationCommitmentId}`,
    `/initiatives/${sampleInitiative.initiativeId}/decision`,
    `/initiatives/${sampleInitiative.initiativeId}/analysis`,
  ]) {
    const response = await fetch(`${base}${path}`);
    assert.equal(response.status, 404, path);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal((await response.json()).data, null);
  }

  for (const [path, idKey, expected] of [
    ["/collective-decisions", "decisionId", [decisionId]],
    ["/collaborative-analysis", "analysisId", [analysisId]],
    ["/implementations", "implementationId", []],
    ["/implementation-commitments", "implementationCommitmentId", []],
  ] as const) {
    const response = await fetch(`${base}${path}`);
    assert.equal(response.status, 200);
    const { data } = await response.json() as { data: Record<string, string>[] };
    assert.deepEqual(data.map((row) => row[idKey]), expected);
  }
});

it("serves real public records and withdraws access when their parent is no longer public", async () => {
  const paths = [
    `/collective-decisions/${decisionId}`,
    `/collaborative-analysis/${analysisId}`,
    `/public/collective-decisions/${decisionId}`,
    `/public/collaborative-analysis/${analysisId}`,
    `/initiatives/${parentId}/decision`,
    `/initiatives/${parentId}/analysis`,
  ];
  for (const path of paths) {
    const response = await fetch(`${base}${path}`);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.ok((await response.json()).data);
  }
  for (const variation of [
    { ...publicParent, administrativelyBlocked: true },
    { ...publicParent, administrativelyBlocked: false, visibility: { policy: "steward_only" } },
    { ...publicParent, administrativelyBlocked: false, lifecyclePhase: "draft" },
  ] satisfies Initiative[]) {
    assert.ok(initiatives.updateInitiative(parentId, variation));
    assert.equal(getPublicInitiativeForLegacyImplementation({
      implementationId: "implementation-real", initiativeId: parentId, status: "Started",
    }), null);
    assert.equal(getPublicInitiativeForLegacyCommitment({
      implementationCommitmentId: "commitment-real", initiativeId: parentId, status: "Active",
    }), null);
    for (const path of paths) {
      const response = await fetch(`${base}${path}`);
      assert.equal(response.status, 404, path);
      assert.equal((await response.json()).data, null);
    }
  }
  initiatives.deleteInitiative(parentId);
  for (const path of paths) {
    const response = await fetch(`${base}${path}`);
    assert.equal(response.status, 404, path);
    assert.equal((await response.json()).data, null);
  }
  assert.ok(decisions.getDecision(decisionId), "the stored record was not removed");
  assert.ok(analyses.getAnalysisById(analysisId), "the stored record was not removed");
});
