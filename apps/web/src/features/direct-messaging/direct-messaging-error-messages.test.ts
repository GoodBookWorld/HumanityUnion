import assert from "node:assert/strict";
import { test } from "node:test";
import { createTranslator } from "next-intl";

import { ApiRequestError } from "../../lib/api-client";
import { resolveParticipantErrorMessage } from "../../lib/participant-error-message";
import { bundledUiMessagePackSource, loadUiMessagesForLocale } from "../i18n/load-ui-messages";
import { fetchDirectConversation, openOrCreateDirectConversation, sendDirectMessage } from "./api";
import { directMessagingWriteErrorMessages } from "./direct-messaging-error-messages";

const diagnostic = "synthetic dependency diagnostic";

async function translator(locale: "en" | "ar") {
  const { messages } = await loadUiMessagesForLocale(locale, [bundledUiMessagePackSource]);
  return createTranslator({ locale, messages, onError: (error) => { throw error; } });
}

test("open and send map known expected errors to localized copy, including a neutral privacy rejection", async () => {
  for (const locale of ["en", "ar"] as const) {
    const t = await translator(locale);
    const unavailable = t("workspace.messagesPage.conversation.unavailableTitle");
    const confirmEmail = t("auth.confirmYourEmail");
    const signInRequired = t("workspace.signInRequired");
    const textRequired = t("workspace.messagesPage.conversation.placeholder");
    const tooLong = t("workspace.messagesPage.conversation.tooLong", { limit: 2000 });
    const invalidCharacters = t("workspace.messagesPage.conversation.invalidCharacters");
    const errorMessages = directMessagingWriteErrorMessages({
      unavailable, confirmEmail, signInRequired, textRequired, tooLong, invalidCharacters,
    });
    const fallback = t("workspace.messagesPage.conversation.sendError");
    const cases = [
      [403, "DIRECT_MESSAGING_BLOCKED", unavailable],
      [403, "DIRECT_MESSAGING_EMAIL_UNVERIFIED", confirmEmail],
      [400, "DIRECT_MESSAGE_TEXT_REQUIRED", textRequired],
      [400, "DIRECT_MESSAGE_TOO_LONG", tooLong],
      [400, "DIRECT_MESSAGE_INVALID_CHARACTERS", invalidCharacters],
      [401, undefined, signInRequired],
      [403, "unrecognized_code", fallback],
      [503, "DIRECT_MESSAGING_BLOCKED", fallback],
      [500, "DIRECT_MESSAGE_TEXT_REQUIRED", fallback],
    ] as const;
    for (const [status, code, expected] of cases) {
      const error = new ApiRequestError(diagnostic, status, { code });
      assert.equal(resolveParticipantErrorMessage(error, fallback, errorMessages), expected);
    }
    assert.equal(resolveParticipantErrorMessage(new Error(diagnostic), fallback, errorMessages), fallback);
  }
});

test("open, load, and send dependency failures never use the API diagnostic as feedback", async (t) => {
  const messages = await translator("en");
  const unavailable = messages("workspace.messagesPage.conversation.unavailableTitle");
  const errorMessages = directMessagingWriteErrorMessages({
    unavailable,
    confirmEmail: messages("auth.confirmYourEmail"),
    signInRequired: messages("workspace.signInRequired"),
  });
  t.mock.method(globalThis, "fetch", async () => Response.json({
    success: false,
    data: null,
    meta: { code: "SERVICE_UNAVAILABLE" },
    links: {},
    message: diagnostic,
  }, { status: 503 }));

  for (const [request, key] of [
    [() => openOrCreateDirectConversation({ participantId: "fixture-participant" }), "openError"],
    [() => fetchDirectConversation("fixture-conversation"), "loadError"],
    [() => sendDirectMessage("fixture-conversation", "Fixture text", "fixture-client-id"), "sendError"],
  ] as const) {
    const fallback = messages(`workspace.messagesPage.conversation.${key}`);
    await assert.rejects(request, (error: unknown) => {
      assert.ok(error instanceof ApiRequestError);
      assert.equal(error.status, 503);
      assert.equal(resolveParticipantErrorMessage(error, fallback, errorMessages), fallback);
      return true;
    });
  }
});
