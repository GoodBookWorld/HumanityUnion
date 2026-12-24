import assert from "node:assert/strict";
import { test } from "node:test";
import type { LanguageActivationJobRecord, WebUiMessagePackRecord } from "@hu/types";
import {
  emptyPendingDomains,
} from "../../../src/modules/language/language-localization-activation/language-activation-job.domains.js";
import {
  ensureWebUiPreparationForUnreadyLocale,
  resumeIncompleteWebUiActivationJobsOnBoot,
} from "../../../src/modules/language/language-localization-activation/language-activation-job.service.js";
import {
  mergeMissingWebUiActivationLeaves,
  tryAdoptPackagedWebUiCatalog,
} from "../../../src/modules/web-ui-message-packs/adopt-packaged-web-ui-catalog.js";
import { processWebUiActivationTick } from "../../../src/modules/web-ui-message-packs/web-ui-activation-preparation.js";

const now = "2026-12-24T20:00:00.000Z";
const existing: WebUiMessagePackRecord = {
  packId: "web-ui-pack-fr",
  locale: "fr",
  status: "published",
  revision: 3,
  messages: { common: { save: "Custom", close: "Manual" }, emptyBranch: {} },
  createdAt: now,
  updatedAt: now,
  sourceNote: "manual import",
  sourceFingerprintsByPath: { "common.save": "manual stamp" },
};

test("guarded merge only fills missing required paths and preserves unrelated tree content", () => {
  const result = mergeMissingWebUiActivationLeaves({
    existing,
    candidate: { common: { save: "Sauvegarder", cancel: "Annuler", close: "Fermer" } },
    requiredPaths: ["common.save", "common.cancel"],
  });
  assert.deepEqual(result.addedPaths, ["common.cancel"]);
  assert.deepEqual(result.messages, {
    common: { save: "Custom", cancel: "Annuler", close: "Manual" },
    emptyBranch: {},
  });
  assert.deepEqual(existing.messages.common, { save: "Custom", close: "Manual" });
});

test("guarded merge cannot replace existing values or publish a draft", () => {
  const candidate = { common: { save: "Sauvegarder", cancel: "Annuler" } };
  const requiredPaths = ["common.save", "common.cancel"];
  assert.throws(() => mergeMissingWebUiActivationLeaves({
    existing: { ...existing, messages: { common: { save: "" } } },
    candidate,
    requiredPaths,
  }), /without changing stored values/);
  assert.throws(() => mergeMissingWebUiActivationLeaves({
    existing: { ...existing, status: "draft" },
    candidate,
    requiredPaths,
  }), /cannot publish an existing draft/);
});

test("frozen mode stops ticks, auto-creation and boot resume before provider or packaged loading", async (t) => {
  const oldMode = process.env.HU_WEB_UI_CATALOG_WRITE_MODE;
  t.after(() => {
    if (oldMode === undefined) delete process.env.HU_WEB_UI_CATALOG_WRITE_MODE;
    else process.env.HU_WEB_UI_CATALOG_WRITE_MODE = oldMode;
  });
  process.env.HU_WEB_UI_CATALOG_WRITE_MODE = "frozen";
  const job: LanguageActivationJobRecord = {
    jobId: "test-job-fr",
    locale: "fr",
    languageId: "test-lang-fr",
    generation: 1,
    status: "running",
    domains: emptyPendingDomains(),
    lastError: null,
    diagnosticSummary: null,
    createdAt: now,
    updatedAt: now,
    startedAt: now,
    completedAt: null,
    createdByParticipantId: null,
    searchEnabledSnapshot: false,
    seoIndexingEnabledSnapshot: false,
  };
  await assert.rejects(processWebUiActivationTick({
    job,
    deps: {
      translator: async () => assert.fail("provider started while frozen"),
      loadPackagedWebUiCatalog: () => assert.fail("packaged adoption started while frozen"),
    },
  }), /writes are frozen/);
  assert.equal((await tryAdoptPackagedWebUiCatalog({ locale: job.locale })).outcome, "rejected");
  assert.equal((await ensureWebUiPreparationForUnreadyLocale({ locale: job.locale })).reason, "catalog_writes_frozen");
  assert.deepEqual(await resumeIncompleteWebUiActivationJobsOnBoot(), { scheduled: 0 });
});
