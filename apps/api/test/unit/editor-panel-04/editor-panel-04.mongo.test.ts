/**
 * HU-EDITOR-PANEL-04 — Mongo notification isolation, audit history, and indexes.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { isMongoAvailableForTests, skipIfMongoUnavailable } from "../../helpers/test-env.js";
import {
  connectMongoClient,
  disconnectMongoClient,
} from "../../../src/infrastructure/mongodb/mongo-connection.js";
import { ensureMongoIndexes } from "../../../src/infrastructure/mongodb/mongo-indexes.js";
import { getMongoCollection } from "../../../src/infrastructure/mongodb/mongo-database.js";
import { MONGO_COLLECTIONS } from "../../../src/infrastructure/mongodb/mongo-collections.js";
import {
  dropIsolatedTestDatabase,
  TEST_DATABASE_ENV_VAR,
} from "../../../scripts/test-mongo-isolation.js";
import { insertAuthUser, deleteAuthUsersByEmailPrefix } from "../../../src/modules/auth/auth-user.repository.js";
import {
  assignEditorGrant,
  deactivateEditorGrant,
  deleteEditorGrantsByParticipantIds,
  updateEditorGrant,
} from "../../../src/modules/editor-grants/index.js";
import { record } from "../../../src/modules/administration/audit.service.js";
import { listEditorModerationHistory } from "../../../src/modules/editor-grants/editor-moderation-history.service.js";
import { listAdminEditorActivity } from "../../../src/modules/editor-grants/admin-editor-activity.service.js";
import { MongoEditorNotificationPersistenceAdapter } from "../../../src/modules/editor-notifications/persistence/editor-notification-mongo.persistence.js";
import {
  dismissEditorNotificationForActor,
  listEditorNotificationsForActor,
} from "../../../src/modules/editor-notifications/editor-notification.service.js";
import { setEditorNotificationPersistenceAdapterForTests } from "../../../src/modules/editor-notifications/persistence/resolve-editor-notification-persistence.js";

if (!isMongoAvailableForTests()) {
  skipIfMongoUnavailable();
}

const testRunId = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const emailPrefix = `editor04-${testRunId}`;

describe("HU-EDITOR-PANEL-04 — Mongo notifications, history, and indexes", () => {
  let adminUserId = "";
  let editorUserId = "";
  let otherEditorUserId = "";
  let editorParticipantId = "";
  let otherParticipantId = "";
  let editorGrantId = "";

  before(async () => {
    assert.match(process.env[TEST_DATABASE_ENV_VAR] ?? "", /^hu_test_/);
    await connectMongoClient();
    await ensureMongoIndexes();
    setEditorNotificationPersistenceAdapterForTests(
      new MongoEditorNotificationPersistenceAdapter(),
    );

    const admin = await insertAuthUser(
      {
        email: `${emailPrefix}-admin@example.com`,
        password: "Password123!",
        displayName: "04 Admin",
        role: "admin",
      },
      `member-admin-${testRunId}`,
    );
    adminUserId = admin.userId;

    const editor = await insertAuthUser(
      {
        email: `${emailPrefix}-editor@example.com`,
        password: "Password123!",
        displayName: "04 Editor",
        role: "member",
      },
      `member-editor-${testRunId}`,
    );
    editorUserId = editor.userId;
    editorParticipantId = editor.memberId;

    const other = await insertAuthUser(
      {
        email: `${emailPrefix}-other@example.com`,
        password: "Password123!",
        displayName: "04 Other Editor",
        role: "member",
      },
      `member-other-${testRunId}`,
    );
    otherEditorUserId = other.userId;
    otherParticipantId = other.memberId;

    const grant = await assignEditorGrant({
      actorUserId: adminUserId,
      body: {
        participantId: editorParticipantId,
        capabilities: [
          "INITIATIVE_EDIT",
          "INITIATIVE_MODERATE",
          "EDITOR_NOTIFICATIONS_READ",
          "MODERATION_HISTORY_READ",
        ],
        geographicScope: { level: "COUNTRY", countryCode: "CA" },
      },
    });
    editorGrantId = grant.editorGrantId;

    await assignEditorGrant({
      actorUserId: adminUserId,
      body: {
        participantId: otherParticipantId,
        capabilities: ["INITIATIVE_MODERATE", "MODERATION_HISTORY_READ"],
        geographicScope: { level: "COUNTRY", countryCode: "US" },
      },
    });
  });

  after(async () => {
    await deleteEditorGrantsByParticipantIds([editorParticipantId, otherParticipantId]);
    await deleteAuthUsersByEmailPrefix(emailPrefix);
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

  it("creates Editor notification indexes on the isolated database", async () => {
    const indexes = await getMongoCollection(MONGO_COLLECTIONS.editorNotifications).indexes();
    const names = indexes.map((index) => index.name);
    assert.ok(names.includes("editor_notification_recipient_source_event_unique"));
    assert.ok(names.includes("editor_notification_expire_at_ttl"));
    const auditIndexes = await getMongoCollection(MONGO_COLLECTIONS.administrationAuditLog).indexes();
    assert.ok(
      auditIndexes.some((index) => index.name === "administration_audit_actor_country_created"),
    );
  });

  it("isolates notification recipients, deduplicates, and keeps dismissed rows", async () => {
    const adapter = new MongoEditorNotificationPersistenceAdapter();
    const sourceEventId = `initiative-published:init-${testRunId}`;
    const inserted = await adapter.insertIfAbsent({
      editorNotificationId: `n-${testRunId}`,
      recipientParticipantId: editorParticipantId,
      recipientGrantId: editorGrantId,
      countryCode: "CA",
      type: "initiative_published",
      createdAt: new Date().toISOString(),
      title: "New Standard Initiative",
      targetHref: "/workspace/editor?section=initiatives",
      sourceEventId,
    });
    assert.equal(inserted, true);
    assert.equal(
      await adapter.insertIfAbsent({
        editorNotificationId: `n2-${testRunId}`,
        recipientParticipantId: editorParticipantId,
        recipientGrantId: editorGrantId,
        countryCode: "CA",
        type: "initiative_published",
        createdAt: new Date().toISOString(),
        title: "New Standard Initiative",
        sourceEventId,
      }),
      false,
    );
    await adapter.insertIfAbsent({
      editorNotificationId: `other-${testRunId}`,
      recipientParticipantId: otherParticipantId,
      recipientGrantId: "other-grant",
      countryCode: "US",
      type: "initiative_published",
      createdAt: new Date().toISOString(),
      title: "New Standard Initiative",
      targetHref: "/workspace/editor?section=initiatives",
      sourceEventId: `${sourceEventId}-other`,
    });

    const listed = await listEditorNotificationsForActor({ actorUserId: editorUserId });
    assert.equal(listed.countryCode, "CA");
    assert.equal(listed.notifications.length, 1);
    assert.equal(listed.notifications[0]?.recipientParticipantId, editorParticipantId);

    await dismissEditorNotificationForActor({
      actorUserId: editorUserId,
      editorNotificationId: `n-${testRunId}`,
    });
    const afterDismiss = await listEditorNotificationsForActor({ actorUserId: editorUserId });
    assert.equal(afterDismiss.notifications.length, 0);
    assert.equal(
      await adapter.insertIfAbsent({
        editorNotificationId: `n3-${testRunId}`,
        recipientParticipantId: editorParticipantId,
        recipientGrantId: editorGrantId,
        countryCode: "CA",
        type: "initiative_published",
        createdAt: new Date().toISOString(),
        title: "New Standard Initiative",
        sourceEventId,
      }),
      false,
    );
  });

  it("persists Editor action audits and isolates moderation history by owner and country", async () => {
    await record({
      actorParticipantId: editorParticipantId,
      action: "editor.moderation.block",
      targetType: "initiative",
      targetId: `init-${testRunId}`,
      reason: "Out of civic scope",
      afterSummary: "administrativelyBlocked=true;authority=EDITOR",
      actorEditorGrantId: editorGrantId,
      actionTimeScopeLevel: "COUNTRY",
      actionTimeCountryCode: "CA",
    });
    await record({
      actorParticipantId: otherParticipantId,
      action: "editor.moderation.block",
      targetType: "initiative",
      targetId: `init-other-${testRunId}`,
      afterSummary: "administrativelyBlocked=true;authority=EDITOR",
      actionTimeScopeLevel: "COUNTRY",
      actionTimeCountryCode: "US",
    });
    await record({
      actorParticipantId: editorParticipantId,
      action: "editor.moderation.unblock",
      targetType: "initiative",
      targetId: `init-us-${testRunId}`,
      afterSummary: "administrativelyBlocked=false",
      actionTimeScopeLevel: "COUNTRY",
      actionTimeCountryCode: "US",
    });

    const history = await listEditorModerationHistory({ actorUserId: editorUserId });
    assert.equal(history.items.every((item) => item.auditId), true);
    assert.equal(
      history.items.some((item) => item.targetId === `init-other-${testRunId}`),
      false,
    );
    assert.equal(
      history.items.some((item) => item.targetId === `init-us-${testRunId}`),
      false,
    );
    assert.equal(
      history.items.some((item) => item.targetId === `init-${testRunId}`),
      true,
    );

    const activity = await listAdminEditorActivity({ actorUserId: adminUserId });
    assert.equal(
      activity.items.some((item) => item.editorParticipantId === editorParticipantId),
      true,
    );
    assert.equal(
      activity.items.some((item) => item.countryCode === "US" && item.editorParticipantId === editorParticipantId),
      true,
    );
  });

  it("hides notifications after capability removal or grant revocation", async () => {
    await updateEditorGrant({
      actorUserId: adminUserId,
      editorGrantId,
      body: {
        capabilities: ["INITIATIVE_EDIT", "MODERATION_HISTORY_READ"],
      },
    });
    await assert.rejects(
      () => listEditorNotificationsForActor({ actorUserId: editorUserId }),
      /EDITOR_NOTIFICATIONS_READ|capability/i,
    );

    await updateEditorGrant({
      actorUserId: adminUserId,
      editorGrantId,
      body: {
        capabilities: [
          "INITIATIVE_EDIT",
          "INITIATIVE_MODERATE",
          "EDITOR_NOTIFICATIONS_READ",
          "MODERATION_HISTORY_READ",
        ],
      },
    });
    await deactivateEditorGrant({ actorUserId: adminUserId, editorGrantId });
    await assert.rejects(
      () => listEditorModerationHistory({ actorUserId: editorUserId }),
      /Active Editor|required/i,
    );
  });
});
