import assert from "node:assert/strict";
import { test } from "node:test";
import { createTranslator } from "next-intl";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiRequestError } from "../../lib/api-client";
import { bundledUiMessagePackSource, loadUiMessagesForLocale } from "../i18n/load-ui-messages";
import { resolveBallotErrorMessage } from "./ballot-error-message";

const diagnostic = "MongoDB private_fixture.ballot_storage; stack trace";
const fallbackKey = "initiativeExperience.collaboration.vote.voteFailed";
const requestError = (status: number, code: string) => new ApiRequestError(diagnostic, status, { code });

test("ballot alerts use existing localized business feedback in LTR and RTL", async () => {
  const closedMessages = [];
  for (const [locale, dir] of [["en", "ltr"], ["ar", "rtl"]]) {
    const { messages } = await loadUiMessagesForLocale(locale!, [bundledUiMessagePackSource]);
    const t = createTranslator({ locale: locale!, messages, onError(error) { throw error; } });
    const alert = (error: unknown): ReactNode =>
      createElement("p", { role: "alert", dir }, resolveBallotErrorMessage(error, t, fallbackKey));
    const closed = t("initiativeExperience.collaboration.vote.unavailableReasons.window_closed");
    const expired = t("initiativeExperience.petitionSignature.errors.signInAgain");
    const email = t("auth.confirmYourEmail");
    assert.ok(renderToStaticMarkup(alert(requestError(409, "VOTE_WINDOW_CLOSED"))).includes(`dir="${dir}">${closed}`));
    assert.ok(renderToStaticMarkup(alert(requestError(401, "AUTHENTICATION_REQUIRED"))).includes(expired));
    assert.ok(renderToStaticMarkup(alert(requestError(403, "EMAIL_VERIFICATION_REQUIRED"))).includes(email));
    assert.doesNotMatch(renderToStaticMarkup(alert(requestError(400, "UNKNOWN_ERROR"))), /MongoDB|ballot_storage/);
    closedMessages.push(closed);
  }
  assert.notEqual(closedMessages[0], closedMessages[1]);
});

test("ballot errors use only recognized business codes or safe retry messages", async () => {
  const { messages } = await loadUiMessagesForLocale("en", [bundledUiMessagePackSource]);
  const t = createTranslator({ locale: "en", messages, onError(error) { throw error; } });
  const resolve = (error: unknown) => resolveBallotErrorMessage(error, t, fallbackKey);
  assert.equal(resolve(requestError(400, "VOTE_CANDIDATE_REQUIRED")),
    t("initiativeExperience.collaboration.vote.errors.candidateRequired"));
  assert.equal(resolve(requestError(403, "region_mismatch")),
    t("initiativeExperience.collaboration.vote.errors.areaMismatch"));
  assert.equal(resolve(requestError(500, "VOTE_WINDOW_CLOSED")),
    t("initiativeExperience.collaboration.vote.errors.retry"), "5xx cannot masquerade as business rejections");
  assert.equal(resolve(new TypeError(diagnostic)), t("initiativeExperience.collaboration.vote.errors.retry"));
  assert.equal(resolve(requestError(400, "UNKNOWN_ERROR")), t(fallbackKey));
  assert.equal(resolve(requestError(400, "constructor")), t(fallbackKey));
  assert.equal(resolve(new Error(diagnostic)), t(fallbackKey));
});
