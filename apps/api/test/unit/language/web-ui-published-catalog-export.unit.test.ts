/**
 * HU-AI-08C.3B.3B — published catalog export is read-only and fingerprint-faithful.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  AdministrationForbiddenError,
  AdministrationUnauthorizedError,
} from "../../../src/modules/administration/administration.errors.js";
import { WebUiMessagePackNotFoundError } from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.errors.js";
import {
  getWebUiMessagePackByLocale,
  resetWebUiMessagePackStoreForTests,
  setWebUiMessagePackForceMemoryForTests,
  upsertWebUiMessagePack,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.repository.js";
import {
  readAdminPublishedWebUiCatalog,
  setWebUiMessagePackAdminAssertOverrideForTests,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.service.js";

const LOCALE = "uk";
const NOTE = "workspace.publishingPage.editor.helpers.editorialNotInserted";

describe("published WEB_UI catalog export", () => {
  beforeEach(() => {
    setWebUiMessagePackForceMemoryForTests(true);
    resetWebUiMessagePackStoreForTests();
    setWebUiMessagePackAdminAssertOverrideForTests(async (userId) => {
      if (!userId.trim()) {
        throw new AdministrationUnauthorizedError();
      }
      if (userId === "member-1") {
        throw new AdministrationForbiddenError("Administrator access is required.");
      }
      return { userId, participantId: "participant-admin" };
    });
  });

  afterEach(() => {
    setWebUiMessagePackAdminAssertOverrideForTests(null);
  });

  it("exports the published messages, revision, and stored fingerprints", async () => {
    await upsertWebUiMessagePack({
      locale: LOCALE,
      status: "published",
      messages: {
        common: { save: "Зберегти", cancel: "Скасувати" },
        workspace: {
          publishingPage: {
            editor: {
              helpers: { editorialNotInserted: "Ця примітка лишається поруч зі статтею." },
            },
          },
        },
      },
      sourceNote: "production",
      updatedByParticipantId: "participant-secret",
      sourceFingerprintsByPath: { "common.save": "fingerprint-save" },
    });
    const before = await getWebUiMessagePackByLocale(LOCALE);
    const exported = await readAdminPublishedWebUiCatalog({
      actorUserId: "admin-1",
      locale: "UK",
    });
    assert.equal(exported.locale, LOCALE);
    assert.equal(exported.status, "published");
    assert.equal(exported.revision, before?.revision);
    assert.equal(exported.messages.common && (exported.messages.common as { save: string }).save, "Зберегти");
    assert.deepEqual(exported.sourceFingerprintsByPath, { "common.save": "fingerprint-save" });
    assert.equal(exported.sourceFingerprintsByPath?.[NOTE], undefined);
    assert.equal(JSON.stringify(exported).includes("Save"), false);
    assert.equal(JSON.stringify(exported).includes("participant-secret"), false);
    assert.equal(JSON.stringify(exported).includes("production"), false);
    exported.sourceFingerprintsByPath!["common.cancel"] = "invented";
    (exported.messages.common as { save: string }).save = "Changed";
    const after = await getWebUiMessagePackByLocale(LOCALE);
    assert.equal(after?.revision, before?.revision);
    assert.equal(after?.sourceFingerprintsByPath?.["common.save"], "fingerprint-save");
    assert.equal(after?.sourceFingerprintsByPath?.["common.cancel"], undefined);
    assert.equal(
      (after?.messages.common as { save: string }).save,
      "Зберегти",
    );
  });

  it("reports a missing published pack and does not export a draft", async () => {
    await assert.rejects(
      () => readAdminPublishedWebUiCatalog({ actorUserId: "admin-1", locale: LOCALE }),
      WebUiMessagePackNotFoundError,
    );
    await upsertWebUiMessagePack({
      locale: LOCALE,
      status: "draft",
      messages: { common: { save: "Draft only" } },
      sourceFingerprintsByPath: { "common.save": "draft-fingerprint" },
      updatedByParticipantId: "participant-secret",
    });
    await assert.rejects(
      () => readAdminPublishedWebUiCatalog({ actorUserId: "admin-1", locale: LOCALE }),
      (error: unknown) => {
        assert.ok(error instanceof WebUiMessagePackNotFoundError);
        assert.match(error.message, /No published WEB_UI catalog exists/);
        assert.equal(error.message.includes("Draft only"), false);
        return true;
      },
    );
    const stored = await getWebUiMessagePackByLocale(LOCALE);
    assert.equal(stored?.status, "draft");
    assert.equal(stored?.revision, 1);
  });

  it("rejects unauthorized and non-administrator requests", async () => {
    await upsertWebUiMessagePack({
      locale: LOCALE,
      status: "published",
      messages: { common: { save: "Зберегти" } },
    });
    await assert.rejects(
      () => readAdminPublishedWebUiCatalog({ actorUserId: "", locale: LOCALE }),
      AdministrationUnauthorizedError,
    );
    await assert.rejects(
      () => readAdminPublishedWebUiCatalog({ actorUserId: "member-1", locale: LOCALE }),
      AdministrationForbiddenError,
    );
    const stored = await getWebUiMessagePackByLocale(LOCALE);
    assert.equal(stored?.revision, 1);
    assert.equal((stored?.messages.common as { save: string }).save, "Зберегти");
  });
});
