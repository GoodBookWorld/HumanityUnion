/**
 * HU-LOCALIZATION-AUTO-07B.2 — Admin condition notification presentation.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  isSafeAdminConditionHref,
  resolveAdminNotificationHref,
  resolveAdminNotificationTypeLabel,
} from "./admin-notification-labels";

const webSrc = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function read(relativeFromWebSrc: string): string {
  return readFileSync(path.join(webSrc, relativeFromWebSrc), "utf8");
}

describe("AUTO-07B.2 Admin condition notification widget", () => {
  it("uses condition titles, validated hashes, and compact severity copy", () => {
    assert.equal(
      resolveAdminNotificationTypeLabel({
        type: "admin_condition",
        title: "Gemini pricing verification expired",
      }),
      "Gemini pricing verification expired",
    );
    assert.equal(
      resolveAdminNotificationHref({
        type: "admin_condition",
        targetHref: "/admin/languages#gemini-pricing",
      }),
      "/admin/languages#gemini-pricing",
    );
    assert.equal(
      resolveAdminNotificationHref({
        type: "admin_condition",
        targetHref: "/admin/languages#localization-issues",
      }),
      "/admin/languages#localization-issues",
    );
    assert.equal(
      resolveAdminNotificationHref({
        type: "admin_condition",
        targetHref: "/admin/languages#localization-approvals",
      }),
      "/admin/languages#localization-approvals",
    );
    assert.equal(
      resolveAdminNotificationHref({
        type: "admin_condition",
        targetHref: "https://evil.example/admin/languages#gemini-pricing",
      }),
      null,
    );
    assert.equal(isSafeAdminConditionHref("/admin/diagnostics"), true);
    assert.equal(isSafeAdminConditionHref("/admin/seo"), false);
  });

  it("preserves activity navigation and corrects inbox count terminology", () => {
    const header = read("features/administration/components/AdminWorkspaceHeader.tsx");
    assert.match(header, /evaluateAdminPricingConditions/);
    assert.match(header, /Notification, \$\{count\} \$\{count === 1 \? "item" : "items"\}/);
    assert.doesNotMatch(header, /unread/);
    assert.match(header, /admin-workspace-header__severity/);
    assert.match(header, /notification\.targetLabel/);
    assert.equal(
      resolveAdminNotificationHref({
        type: "participant_registered",
        targetHref: "/admin/participants",
        sourceEventId: "member-registered:member-1",
      }),
      "/admin/participants?participantId=member-1",
    );
  });
});
