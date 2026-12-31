/**
 * HU-EDITOR-PANEL-06 — Editor Panel localization discovery and runtime eligibility.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  classifyWebUiCoveragePath,
  isEditorFacingWebUiLocalizationPath,
  isLifecycleDiscoverableWebUiPath,
  isOrdinaryCoverageRequiredPath,
  isParticipantWebUiRequiredPath,
  isPublicReaderWebUiRequiredPath,
  type WebUiMessagePackRecord,
  type WebUiMessageTree,
} from "@hu/types";

import { prepareTranslationReviewCandidate } from "../../../src/modules/web-ui-message-packs/discover-translation-candidates.js";
import {
  observeCatalogLeaves,
  prepareCatalogSource,
} from "../../../src/modules/web-ui-message-packs/observe-web-ui-synchronization.js";
import { loadPackagedWebUiCatalog } from "../../../src/modules/web-ui-message-packs/packaged-web-ui-catalog.js";
import { discoverRuntimeTranslationReviews } from "../../../src/modules/web-ui-message-packs/runtime-translation-discovery.js";
import { flattenWebUiCatalogLeaves } from "../../../src/modules/web-ui-message-packs/web-ui-catalog-parity.js";
import {
  collectStringPaths,
  loadBundledEnglishWebUiMessagePack,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.validate.js";
import { readWebUiMessagePath } from "../../../src/modules/web-ui-message-packs/web-ui-leaf-reuse.js";

const dir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(dir, "../../../../../");
const locales = ["en", "uk", "zh-Hant", "ar", "pt", "he", "fr", "ka", "es", "de"] as const;
const stamp = "2026-12-30T00:00:00Z";

function readWebCatalog(locale: string): WebUiMessageTree {
  return JSON.parse(
    readFileSync(path.join(repoRoot, `apps/web/src/features/i18n/messages/${locale}.json`), "utf8"),
  ) as WebUiMessageTree;
}

function editorPanelPaths(english: WebUiMessageTree): string[] {
  return collectStringPaths(english as Record<string, unknown>).filter((pathKey) =>
    pathKey.startsWith("editorPanel."),
  );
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

function publishedPack(locale: string, messages: WebUiMessageTree): WebUiMessagePackRecord {
  return {
    packId: `${locale}-editor06`,
    locale,
    revision: 4,
    status: "published",
    messages,
    createdAt: stamp,
    updatedAt: stamp,
    updatedByParticipantId: null,
    sourceNote: "isolated editor panel publication fixture",
  };
}

describe("HU-EDITOR-PANEL-06 — Editor localization lifecycle", () => {
  it("keeps all 257 Editor Panel keys privileged and lifecycle-discoverable", () => {
    const english = loadBundledEnglishWebUiMessagePack() as WebUiMessageTree;
    const paths = editorPanelPaths(english);
    assert.equal(paths.length, 257);
    for (const pathKey of paths) {
      const classification = classifyWebUiCoveragePath(pathKey);
      assert.equal(classification.kind, "privileged", pathKey);
      assert.equal(classification.publicRequired, false, pathKey);
      assert.equal(classification.participantRequired, false, pathKey);
      assert.equal(isPublicReaderWebUiRequiredPath(pathKey), false, pathKey);
      assert.equal(isParticipantWebUiRequiredPath(pathKey), false, pathKey);
      assert.equal(isOrdinaryCoverageRequiredPath(pathKey), false, pathKey);
      assert.equal(isEditorFacingWebUiLocalizationPath(pathKey), true, pathKey);
      assert.equal(isLifecycleDiscoverableWebUiPath(pathKey), true, pathKey);
    }
    assert.equal(isEditorFacingWebUiLocalizationPath("workspace.editorPanel"), true);
    assert.equal(isLifecycleDiscoverableWebUiPath("workspace.editorPanel"), true);
    assert.equal(isOrdinaryCoverageRequiredPath("workspace.editorPanel"), false);
    assert.equal(isLifecycleDiscoverableWebUiPath("workspace.administration.title"), false);
    assert.equal(isLifecycleDiscoverableWebUiPath("workspace.adminPanel.title"), false);
    assert.equal(isPublicReaderWebUiRequiredPath("common.save"), true);
    assert.equal(isParticipantWebUiRequiredPath("notifications.title"), true);
  });

  it("keeps actual translated Editor Panel values in every installed catalog", () => {
    const english = flattenWebUiCatalogLeaves(readWebCatalog("en"));
    const paths = [...english.keys()].filter((pathKey) => pathKey.startsWith("editorPanel."));
    assert.equal(paths.length, 257);
    for (const locale of locales) {
      const web = flattenWebUiCatalogLeaves(readWebCatalog(locale));
      const packaged = flattenWebUiCatalogLeaves(loadPackagedWebUiCatalog(locale));
      let translated = 0;
      let identical = 0;
      for (const pathKey of paths) {
        const webValue = web.get(pathKey);
        const packagedValue = packaged.get(pathKey);
        assert.equal(typeof webValue, "string", `${locale} ${pathKey}`);
        assert.ok(webValue?.trim(), `${locale} ${pathKey}`);
        assert.equal(webValue, packagedValue, `${locale} ${pathKey}`);
        if (locale === "en" || webValue !== english.get(pathKey)) {
          translated += 1;
        } else {
          identical += 1;
        }
      }
      assert.equal(translated + identical, 257, locale);
      if (locale !== "en") {
        assert.ok(translated >= 246, `${locale} translated ${translated}`);
        assert.notEqual(web.get("editorPanel.title"), english.get("editorPanel.title"), locale);
        assert.notEqual(
          web.get("editorPanel.nav.moderationHistory"),
          english.get("editorPanel.nav.moderationHistory"),
          locale,
        );
      }
    }
  });

  it("includes Editor Panel keys in Localization Center catalog observation", () => {
    const english = loadBundledEnglishWebUiMessagePack();
    const source = prepareCatalogSource(english, "api_packaged_english");
    const keys = new Set(source.leaves.map((leaf) => leaf.key));
    assert.equal(keys.has("editorPanel.title"), true);
    assert.equal(keys.has("editorPanel.notifications.title"), true);
    assert.equal(keys.has("workspace.editorPanel"), true);
    assert.equal(keys.has("workspace.administration.title"), false);
    assert.equal([...keys].filter((key) => key.startsWith("editorPanel.")).length, 257);
  });

  it("discovers unpublished Editor Panel translations without treating Admin keys as eligible", () => {
    const english = loadBundledEnglishWebUiMessagePack() as WebUiMessageTree;
    const uk = loadPackagedWebUiCatalog("uk") as WebUiMessageTree;
    const publishedMessages = withoutEditorPanel(uk);
    const source = prepareCatalogSource(english, "api_packaged_english");
    const groups = observeCatalogLeaves({
      source,
      published: publishedPack("uk", publishedMessages),
      packaged: uk,
      canConsiderPackagedUpdates: true,
    });
    assert.ok(groups.packagedCandidates.count >= 250, String(groups.packagedCandidates.count));
    assert.ok(
      groups.packagedCandidates.sample.some((key) => key.startsWith("editorPanel.")) ||
        groups.missing.sample.some((key) => key.startsWith("editorPanel.")),
    );
    assert.equal(
      groups.packagedCandidates.sample.concat(groups.missing.sample).some((key) =>
        key.startsWith("workspace.administration"),
      ),
      false,
    );

    const candidate = prepareTranslationReviewCandidate({
      locale: "uk",
      path: "editorPanel.title",
      source: "Editor Panel",
      published: publishedMessages,
      target: "Панель редактора",
    });
    assert.equal(candidate.reason, null);
    assert.equal(candidate.candidate?.operation, "insert");
    assert.equal(candidate.candidate?.target, "Панель редактора");

    const admin = prepareTranslationReviewCandidate({
      locale: "uk",
      path: "workspace.administration.title",
      source: String(readWebUiMessagePath(english, "workspace.administration.title") ?? "Administration"),
      published: publishedMessages,
      target: "Адміністрування",
    });
    assert.equal(admin.candidate, null);
    assert.match(admin.reason ?? "", /localization lifecycle coverage/);

    const discovery = discoverRuntimeTranslationReviews(
      {
        languageId: "uk-editor06",
        locale: "uk",
        catalogs: {
          source,
          parity: null,
          englishPackage: { status: "available", messages: english },
        },
        packaged: uk,
        activation: null,
        published: publishedPack("uk", publishedMessages),
      },
      {
        previousSource: () => undefined,
        previousPackagedFingerprint: () => undefined,
      },
      [],
    );
    assert.ok(discovery.counts.packaged > 0, JSON.stringify(discovery.counts));
    const discoveredPaths = discovery.batches.flatMap((batch) =>
      batch.entries.map((entry) => entry.path),
    );
    assert.ok(discoveredPaths.some((pathKey) => pathKey.startsWith("editorPanel.")));
    assert.equal(
      discoveredPaths.some((pathKey) => pathKey.startsWith("workspace.administration")),
      false,
    );
  });
});
