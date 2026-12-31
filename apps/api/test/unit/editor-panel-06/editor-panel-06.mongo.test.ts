/**
 * HU-EDITOR-PANEL-06 — isolated published-catalog persistence for Editor Panel keys.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import type { WebUiMessageTree } from "@hu/types";

import { isMongoAvailableForTests, skipIfMongoUnavailable } from "../../helpers/test-env.js";
import {
  connectMongoClient,
  disconnectMongoClient,
} from "../../../src/infrastructure/mongodb/mongo-connection.js";
import {
  dropIsolatedTestDatabase,
  TEST_DATABASE_ENV_VAR,
} from "../../../scripts/test-mongo-isolation.js";
import { loadPackagedWebUiCatalog } from "../../../src/modules/web-ui-message-packs/packaged-web-ui-catalog.js";
import {
  getPublishedWebUiRuntimePayload,
  upsertWebUiMessagePack,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.repository.js";
import { readWebUiMessagePath } from "../../../src/modules/web-ui-message-packs/web-ui-leaf-reuse.js";

if (!isMongoAvailableForTests()) {
  skipIfMongoUnavailable();
}

function withoutEditorPanel(messages: WebUiMessageTree): WebUiMessageTree {
  const next = structuredClone(messages) as Record<string, unknown>;
  delete next.editorPanel;
  const workspace = next.workspace;
  if (workspace && typeof workspace === "object" && !Array.isArray(workspace)) {
    delete (workspace as Record<string, unknown>).editorPanel;
  }
  return next as WebUiMessageTree;
}

describe("HU-EDITOR-PANEL-06 — isolated published Editor Panel catalogs", () => {
  before(async () => {
    assert.match(process.env[TEST_DATABASE_ENV_VAR] ?? "", /^hu_test_/);
    await connectMongoClient();
  });

  after(async () => {
    const isolatedName = process.env[TEST_DATABASE_ENV_VAR]?.trim();
    const uri = process.env.MONGODB_URI?.trim();
    if (isolatedName?.startsWith("hu_test_") && uri) {
      try {
        await dropIsolatedTestDatabase({ databaseName: isolatedName, uri });
      } catch {
        // best-effort cleanup
      }
    }
    await disconnectMongoClient();
  });

  it("stores unpublished then published Editor Panel translations for uk and ar", async () => {
    for (const locale of ["uk", "ar"] as const) {
      const packaged = loadPackagedWebUiCatalog(locale) as WebUiMessageTree;
      const unpublished = withoutEditorPanel(packaged);
      await upsertWebUiMessagePack({
        locale,
        status: "published",
        messages: unpublished,
        sourceNote: "editor panel 06 unpublished fixture",
      });
      const missing = await getPublishedWebUiRuntimePayload(locale);
      assert.ok(missing);
      assert.equal(readWebUiMessagePath(missing.messages, "editorPanel.title"), undefined);

      await upsertWebUiMessagePack({
        locale,
        status: "published",
        messages: packaged,
        sourceNote: "editor panel 06 published fixture",
      });
      const published = await getPublishedWebUiRuntimePayload(locale);
      assert.ok(published);
      assert.equal(
        readWebUiMessagePath(published.messages, "editorPanel.title"),
        readWebUiMessagePath(packaged, "editorPanel.title"),
      );
      assert.notEqual(readWebUiMessagePath(published.messages, "editorPanel.title"), "Editor Panel");
    }
  });
});
