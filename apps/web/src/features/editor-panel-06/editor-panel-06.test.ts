/**
 * HU-EDITOR-PANEL-06 — Editor Panel runtime catalog resolution.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { AbstractIntlMessages } from "next-intl";

import {
  loadBundledUiMessagePack,
  loadUiMessagesForLocale,
  resolveMergedMessage,
} from "../i18n/load-ui-messages.js";
import type { UiMessagePackSource } from "../i18n/remote-pack-seam.js";

function withoutEditorPanel(messages: AbstractIntlMessages): AbstractIntlMessages {
  const next = structuredClone(messages) as Record<string, unknown>;
  delete next.editorPanel;
  const workspace = next.workspace;
  if (workspace && typeof workspace === "object" && !Array.isArray(workspace)) {
    delete (workspace as Record<string, unknown>).editorPanel;
  }
  return next as AbstractIntlMessages;
}

function remoteSource(messages: AbstractIntlMessages): UiMessagePackSource {
  return {
    async load(locale) {
      return { locale, source: "remote", messages };
    },
  };
}

describe("HU-EDITOR-PANEL-06 — published Editor Panel runtime resolution", () => {
  it("falls back to English when the published pack omits Editor Panel keys", async () => {
    const uk = await loadBundledUiMessagePack("uk");
    assert.ok(uk);
    const loaded = await loadUiMessagesForLocale("uk", [
      remoteSource(withoutEditorPanel(uk.messages)),
    ]);
    assert.equal(loaded.packSource, "remote");
    assert.equal(resolveMergedMessage(loaded.messages, "editorPanel", "title"), "Editor Panel");
    assert.notEqual(resolveMergedMessage(loaded.messages, "editorPanel", "title"), "Панель редактора");
  });

  it("renders published Ukrainian and Arabic Editor Panel translations", async () => {
    for (const [locale, title] of [
      ["uk", "Панель редактора"],
      ["ar", "لوحة المحرر"],
      ["he", "לוח עורכים"],
    ] as const) {
      const bundled = await loadBundledUiMessagePack(locale);
      const messages =
        bundled?.messages ??
        ((await import(`../i18n/messages/${locale}.json`, { with: { type: "json" } }))
          .default as AbstractIntlMessages);
      const loaded = await loadUiMessagesForLocale(locale, [remoteSource(messages)]);
      assert.equal(loaded.packSource, "remote");
      assert.equal(resolveMergedMessage(loaded.messages, "editorPanel", "title"), title, locale);
    }
  });

  it("keeps public and Participant runtime keys on the published catalog", async () => {
    const uk = await loadBundledUiMessagePack("uk");
    assert.ok(uk);
    const loaded = await loadUiMessagesForLocale("uk", [remoteSource(uk.messages)]);
    assert.equal(typeof resolveMergedMessage(loaded.messages, "common", "save"), "string");
    assert.notEqual(resolveMergedMessage(loaded.messages, "common", "save"), "Save");
  });
});
