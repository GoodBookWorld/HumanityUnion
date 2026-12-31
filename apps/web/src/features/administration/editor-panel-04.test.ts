import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(dir, "../../../../..");

function readRepo(relativePath: string): string {
  return readFileSync(path.join(repoRoot, relativePath), "utf8");
}

describe("HU-EDITOR-PANEL-04 WEB integration", () => {
  it("adds notifications, moderation history, and Admin Editor Activity views", () => {
    const panel = readRepo("apps/web/src/features/administration/components/EditorPanelSection.tsx");
    const widget = readRepo(
      "apps/web/src/features/administration/components/EditorNotificationWidget.tsx",
    );
    const history = readRepo(
      "apps/web/src/features/administration/components/EditorModerationHistorySection.tsx",
    );
    const admin = readRepo("apps/web/src/features/administration/components/AdminEditorsSection.tsx");
    assert.match(panel, /EditorNotificationWidget/);
    assert.match(panel, /moderation-history/);
    assert.match(panel, /EDITOR_NOTIFICATIONS_READ/);
    assert.match(widget, /clearEditorNotifications/);
    assert.match(history, /fetchEditorModerationHistory/);
    assert.match(admin, /Editor Activity/);
    assert.match(admin, /AdminEditorActivitySection/);
  });

  it("localizes Editor-facing 04 keys in every installed catalog", () => {
    for (const locale of ["en", "uk", "zh-Hant", "ar", "pt", "he", "fr", "ka", "es", "de"]) {
      const catalog = JSON.parse(
        readRepo(`apps/web/src/features/i18n/messages/${locale}.json`),
      ) as { editorPanel: { nav: { moderationHistory?: string }; notifications?: { title?: string } } };
      assert.ok(catalog.editorPanel.nav.moderationHistory);
      assert.ok(catalog.editorPanel.notifications?.title);
      if (locale !== "en") {
        assert.notEqual(catalog.editorPanel.nav.moderationHistory, "Moderation History");
      }
    }
  });
});
