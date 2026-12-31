/**
 * HU-EDITOR-PANEL-03 — Editor Panel analytics sections, lazy loading, and catalog keys.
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

describe("HU-EDITOR-PANEL-03 — Editor Panel sections", () => {
  it("lazy-loads Analytics, Geographic Development, and Regional Development", () => {
    const section = readWeb("features/administration/components/EditorPanelSection.tsx");
    assert.match(section, /hasTool\("analytics"\)/);
    assert.match(section, /hasTool\("geo-development"\)/);
    assert.match(section, /hasTool\("regional-development"\)/);
    assert.match(section, /EditorAnalyticsSection/);
    assert.match(section, /activeSection === "analytics"/);
    assert.match(section, /activeSection === "geo-development"/);
    assert.match(section, /activeSection === "regional-development"/);
    assert.match(section, /hasTool\("directory"\)/);
    assert.match(section, /hasTool\("initiatives"\)/);
  });

  it("shows analytics subsections only from granted capabilities", () => {
    const analytics = readWeb("features/administration/components/EditorAnalyticsSection.tsx");
    assert.match(analytics, /ANALYTICS_TRAFFIC_READ/);
    assert.match(analytics, /ANALYTICS_PAGES_READ/);
    assert.match(analytics, /CIVIC_ACTIVITY_READ/);
    assert.match(analytics, /fetchEditorTrafficAnalytics/);
    assert.match(analytics, /t\("unavailable"\)/);
    assert.doesNotMatch(analytics, /fakeViews|sampleTraffic|mock/i);
  });

  it("keeps Admin civic activity and RRP overview in existing Admin surfaces", () => {
    const views = readWeb("features/administration/admin-panel-sections.ts");
    const participants = readWeb("features/administration/components/AdminParticipantsSection.tsx");
    assert.match(views, /Civic Activity/);
    assert.match(participants, /AdminRrpOverviewSection/);
    assert.match(participants, /AdminRrpApplicationModal/);
  });

  it("registers editorPanel 03 keys across installed catalogs", async () => {
    for (const locale of ["en", "uk", "zh-Hant", "ar", "pt", "he", "fr", "ka", "es", "de"]) {
      const catalog = await import(`../i18n/messages/${locale}.json`, {
        with: { type: "json" },
      });
      assert.equal(typeof catalog.default.editorPanel.nav.analytics, "string");
      assert.equal(typeof catalog.default.editorPanel.nav.geoDevelopment, "string");
      assert.equal(typeof catalog.default.editorPanel.metrics.publicChoiceVotes, "string");
      assert.equal(typeof catalog.default.editorPanel.rrpStatus.approved, "string");
    }
  });
});
