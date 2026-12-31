/**
 * HU-EDITOR-PANEL-04 — notifications, moderation history, Editor Activity, and audit coverage.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  EDITOR_ACTIVATED_PANEL_CAPABILITY_IDS,
  EDITOR_ACTIVITY_ACTIONS,
  EDITOR_NOTIFICATION_TYPES,
  classifyWebUiCoveragePath,
  isEditorFacingWebUiLocalizationPath,
  isLifecycleDiscoverableWebUiPath,
  isParticipantWebUiRequiredPath,
  isPublicReaderWebUiRequiredPath,
} from "@hu/types";

import { MemoryEditorNotificationPersistenceAdapter } from "../../../src/modules/editor-notifications/persistence/editor-notification-memory.persistence.js";
import { isWorldScopedInitiativeExcludedFromTerritorialCivicAnalytics } from "../../../src/modules/editor-grants/editor-territorial-read.contracts.js";

const dir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(dir, "../../../../../");

function readRepo(relativePath: string): string {
  return readFileSync(path.join(repoRoot, relativePath), "utf8");
}

describe("HU-EDITOR-PANEL-04 — capability activation and isolation", () => {
  it("activates notifications and moderation history without Admin bypass", () => {
    assert.equal(EDITOR_ACTIVATED_PANEL_CAPABILITY_IDS.includes("EDITOR_NOTIFICATIONS_READ"), true);
    assert.equal(EDITOR_ACTIVATED_PANEL_CAPABILITY_IDS.includes("MODERATION_HISTORY_READ"), true);
    const auth = readRepo("apps/api/src/modules/editor-grants/editor-grant.authorization.ts");
    const notifications = readRepo(
      "apps/api/src/modules/editor-notifications/editor-notification.service.ts",
    );
    const history = readRepo("apps/api/src/modules/editor-grants/editor-moderation-history.service.ts");
    const activity = readRepo("apps/api/src/modules/editor-grants/admin-editor-activity.service.ts");
    assert.match(auth, /assertActiveCountryEditorCapability/);
    assert.match(notifications, /EDITOR_NOTIFICATIONS_READ/);
    assert.match(notifications, /isWorldScopedInitiative/);
    assert.doesNotMatch(notifications, /adminNotifications/);
    assert.match(history, /MODERATION_HISTORY_READ/);
    assert.match(history, /actorParticipantId: grant.participantId/);
    assert.match(activity, /role !== "admin"/);
    assert.match(activity, /actionTimeCountryCode/);
  });

  it("keeps supported notification types limited to existing domain events", () => {
    assert.deepEqual([...EDITOR_NOTIFICATION_TYPES], [
      "initiative_published",
      "public_choice_published",
      "initiative_republished",
      "public_choice_republished",
      "country_people_changed",
    ]);
    const consumers = readRepo(
      "apps/api/src/modules/editor-notifications/editor-notification.consumers.ts",
    );
    assert.match(consumers, /InitiativePublished|initiativePublished|initiative-published/);
    assert.doesNotMatch(consumers, /rrp_application_submitted/);
    assert.equal(
      isWorldScopedInitiativeExcludedFromTerritorialCivicAnalytics({ participationScope: "world" }),
      true,
    );
  });

  it("deduplicates Editor notifications and keeps dismissed rows from being recreated", async () => {
    const adapter = new MemoryEditorNotificationPersistenceAdapter();
    const row = {
      editorNotificationId: "n1",
      recipientParticipantId: "p1",
      recipientGrantId: "g1",
      countryCode: "CA",
      type: "initiative_published" as const,
      createdAt: "2026-12-30T00:00:00.000Z",
      title: "New Standard Initiative",
      sourceEventId: "initiative-published:init-1",
    };
    assert.equal(await adapter.insertIfAbsent(row), true);
    assert.equal(await adapter.insertIfAbsent({ ...row, editorNotificationId: "n2" }), false);
    assert.equal(
      await adapter.dismissOwned({
        editorNotificationId: "n1",
        recipientParticipantId: "p1",
        countryCode: "CA",
      }),
      true,
    );
    assert.equal(await adapter.countVisible({ recipientParticipantId: "p1", countryCode: "CA" }), 0);
    assert.equal(await adapter.insertIfAbsent({ ...row, editorNotificationId: "n3" }), false);
    assert.equal(
      await adapter.countVisible({ recipientParticipantId: "p2", countryCode: "CA" }),
      0,
    );
  });

  it("records missing Editor mutation audits and keeps page totals honest when truncated", () => {
    const initiativeEditor = readRepo("apps/api/src/modules/initiatives/initiative-editor.service.ts");
    const candidate = readRepo(
      "apps/api/src/modules/public-choice-candidate/public-choice-candidate.service.ts",
    );
    const pages = readRepo("apps/api/src/modules/traffic-analytics/editor-country-pages.service.ts");
    const routes = readRepo("apps/api/src/modules/editor-grants/editor-panel.routes.ts");
    const adminRoutes = readRepo("apps/api/src/modules/editor-grants/editor-grant.admin.routes.ts");
    assert.match(initiativeEditor, /editor.initiative.update/);
    assert.match(initiativeEditor, /editor.public_choice.republish/);
    assert.match(candidate, /editor.public_choice.candidate.update/);
    assert.ok(EDITOR_ACTIVITY_ACTIONS.includes("editor.moderation.block"));
    assert.match(pages, /pathAggregationTruncated/);
    assert.match(pages, /available: false/);
    assert.match(routes, /\/notifications/);
    assert.match(routes, /\/moderation-history/);
    assert.match(routes, /private, no-store/);
    assert.match(adminRoutes, /\/activity/);
  });

  it("classifies Editor Panel catalog keys as privileged Editor tooling", () => {
    for (const pathKey of [
      "editorPanel.title",
      "editorPanel.nav.moderationHistory",
      "editorPanel.notifications.title",
      "editorPanel.history.territoryNotRecorded",
    ]) {
      const classification = classifyWebUiCoveragePath(pathKey);
      assert.equal(classification.unknown, false, pathKey);
      assert.equal(classification.kind, "privileged", pathKey);
      assert.equal(isPublicReaderWebUiRequiredPath(pathKey), false, pathKey);
      assert.equal(isParticipantWebUiRequiredPath(pathKey), false, pathKey);
      assert.equal(isEditorFacingWebUiLocalizationPath(pathKey), true, pathKey);
      assert.equal(isLifecycleDiscoverableWebUiPath(pathKey), true, pathKey);
    }
  });
});
