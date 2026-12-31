/**
 * HU-EDITOR-PANEL-02 — Editor Panel navigation, lazy loading, and localization contracts.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const webSrc = path.resolve(dir, "../..");

function readWeb(relativePath: string): string {
  return readFileSync(path.join(webSrc, relativePath), "utf8");
}

describe("HU-EDITOR-PANEL-02 — Editor Panel navigation", () => {
  it("defaults to Overview and lazy-loads authorized sections", () => {
    const section = readWeb("features/administration/components/EditorPanelSection.tsx");
    assert.match(section, /useSearchParams/);
    assert.match(section, /activeSection === "overview"/);
    assert.match(section, /hasTool\("directory"\)/);
    assert.match(section, /hasTool\("initiatives"\)/);
    assert.match(section, /fetchEditorDirectory/);
    assert.match(section, /limit: PAGE_SIZE/);
    assert.match(section, /hasTool\("analytics"\)/);
    assert.doesNotMatch(section, /Moderation History/);
    assert.doesNotMatch(section, /\/admin\/traffic|Admin Panel/);
  });

  it("preserves existing tools and route compatibility", () => {
    const page = readWeb("app/workspace/editor/page.tsx");
    const section = readWeb("features/administration/components/EditorPanelSection.tsx");
    assert.match(page, /\/workspace\/editor|EditorPanelSection/);
    assert.match(section, /hasTool\("media-resources"\)/);
    assert.match(section, /hasTool\("beta-access"\)/);
    assert.match(section, /hasTool\("country-people"\)/);
    assert.match(section, /\/workspace\/editor\?section=/);
  });

  it("localizes geography, status, and RTL table alignment", () => {
    const section = readWeb("features/administration/components/EditorPanelSection.tsx");
    const css = readWeb("features/administration/components/editor-panel.css");
    assert.match(section, /useCountryDisplayName/);
    assert.match(section, /resolveInitiativeStatusDisplayLabel/);
    assert.match(css, /text-align: start/);
    assert.match(css, /\[dir="rtl"\]/);
    assert.match(css, /min-width: 11rem/);
  });

  it("registers editorPanel keys across installed catalogs", async () => {
    for (const locale of ["en", "uk", "zh-Hant", "ar", "pt", "he", "fr", "ka", "es", "de"]) {
      const catalog = await import(`../i18n/messages/${locale}.json`, {
        with: { type: "json" },
      });
      assert.equal(typeof catalog.default.editorPanel.title, "string");
      assert.equal(typeof catalog.default.editorPanel.nav.overview, "string");
      assert.equal(typeof catalog.default.editorPanel.directoryPrivacy, "string");
    }
  });
});
