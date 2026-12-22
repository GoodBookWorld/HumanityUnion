import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { createTranslator } from "next-intl";

import { ApiRequestError } from "../../lib/api-client";
import { bundledUiMessagePackSource, loadUiMessagesForLocale } from "../i18n/load-ui-messages";
import { resolveNotificationActionError, resolveNotificationEmailActionError } from "./notification-error-messages";

function read(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

describe("Workspace and Notifications participant error presentation", () => {
  it("uses localized fallbacks in the workspace dashboard and Active Allies error branch", () => {
    const home = read("../workspace-home/components/WorkspaceHomeDashboard.tsx");
    const messages = read("../direct-messaging/components/DirectMessagesWorkspace.tsx");

    assert.match(home, /resolveParticipantErrorMessage\(loadError, t\("home\.loadError"\), \{\s*byStatus: \{ 401: t\("signInRequired"\) \}/);
    assert.match(messages, /resolveParticipantErrorMessage\(error, t\("allies\.loadError"\)\)/);
    assert.match(messages, /catch \(error\) \{\s*if \(isAuthenticationRequiredError\(error\)\)/);
    assert.doesNotMatch(`${home}\n${messages}`, /\b(?:loadError|error)\.message\b/);
  });

  it("localizes Notification Center load and action failures without displaying exception text", () => {
    const center = read("./components/NotificationCenterPageContent.tsx");
    const proposal = read("./components/ImplementationCommitmentProposalActions.tsx");

    assert.match(center, /resolveParticipantErrorMessage\(fetchError, t\("errors\.notificationsFailed"\)\)/);
    assert.match(center, /resolveParticipantErrorMessage\(fetchError, t\("errors\.messagesFailed"\)\)/);
    assert.match(center, /setMarkAllError\(resolveNotificationActionError\(error,/);
    assert.match(center, /setClearArchiveError\(resolveNotificationActionError\(error,/);
    assert.match(center, /notificationsState === "error"[\s\S]*?role="alert"[\s\S]*?: notificationsState === "unauthenticated"/);
    assert.match(proposal, /proposalActions\.requestFailed/);
    assert.doesNotMatch(`${center}\n${proposal}`, /\b(?:fetchError|error|err)\.message\b/);
  });

  it("distinguishes incorrect, expired, and rate-limited email codes in LTR and RTL", async () => {
    const widget = read("./components/EmailNotificationsSettingsWidget.tsx");
    assert.match(widget, /resolveParticipantErrorMessage\(error, t\("loadError"\)\)/);
    assert.match(widget, /resolveParticipantErrorMessage\(error, t\("saveError"\)/);
    assert.match(widget, /resolveNotificationEmailActionError\(error, tError\)/);
    assert.match(widget, /result\.emailSent === false[\s\S]*?auth\.couldNotSendConfirmationCode/);
    assert.doesNotMatch(widget, /formatAuthFormError|\b(?:error|message)\.message/);

    for (const locale of ["en", "ar"]) {
      const { messages } = await loadUiMessagesForLocale(locale, [bundledUiMessagePackSource]);
      const t = createTranslator({ locale, messages, onError(error) { throw error; } });
      const present = (error: unknown) => resolveNotificationEmailActionError(error, t);
      assert.equal(present(new ApiRequestError("private diagnostic", 429)), t("notifications.emailSettings.rateLimited"));
      assert.equal(present(new ApiRequestError("ignored", 400, { code: "NOTIFICATION_EMAIL_CODE_INVALID" })),
        t("notifications.emailSettings.codeInvalid"));
      assert.equal(present(new ApiRequestError("ignored", 400, { code: "NOTIFICATION_EMAIL_CODE_EXPIRED" })),
        t("notifications.emailSettings.codeExpired"));
      assert.equal(present(new ApiRequestError("expired provider diagnostic", 500)), t("notifications.emailSettings.altActionError"));
      assert.equal(present(new Error("network diagnostic")), t("notifications.emailSettings.altActionError"));
    }
  });

  it("maps notification ownership and state failures without exposing dependency messages", async () => {
    const { messages } = await loadUiMessagesForLocale("en", [bundledUiMessagePackSource]);
    const t = createTranslator({ locale: "en", messages, namespace: "notifications", onError(error) { throw error; } });
    const action = (status: number, code: string) =>
      resolveNotificationActionError(new ApiRequestError("private diagnostic", status, { code }), t);
    assert.equal(action(403, "NOTIFICATION_FORBIDDEN"), t("errors.forbidden"));
    assert.equal(action(404, "NOTIFICATION_NOT_FOUND"), t("errors.notFound"));
    assert.equal(action(400, "NOTIFICATION_NOT_ARCHIVED"), t("errors.notArchived"));
    assert.equal(action(500, "NOTIFICATION_FORBIDDEN"), t("errors.actionFailed"));
  });
});
