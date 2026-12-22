import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createTranslator } from "next-intl";

import { ApiRequestError } from "../../lib/api-client";
import { resolveParticipantErrorMessage } from "../../lib/participant-error-message";
import { bundledUiMessagePackSource, loadUiMessagesForLocale } from "../i18n/load-ui-messages";
import type englishMessages from "../i18n/messages/en.json";

const source = readFileSync(new URL("./components/ImplementationCommitmentProposalActions.tsx", import.meta.url), "utf8");
const cases = [
  [401, "AUTHENTICATION_REQUIRED", 't("signInPrompt")', "notifications.signInPrompt"],
  [403, "IMPLEMENTATION_COMMITMENT_FORBIDDEN", "unavailable", "initiativeExperience.states.unavailable"],
  [404, "IMPLEMENTATION_COMMITMENT_NOT_FOUND", "unavailable", "initiativeExperience.states.unavailable"],
  [409, "IMPLEMENTATION_COMMITMENT_PROPOSAL_UNAVAILABLE", "unavailable", "initiativeExperience.states.unavailable"],
  [409, "IMPLEMENTATION_COMMITMENT_TRANSFER_UNAVAILABLE", "unavailable", "initiativeExperience.states.unavailable"],
  [409, "IMPLEMENTATION_COMMITMENT_ALREADY_ACCEPTED", 't("proposalActions.accepted")', "notifications.proposalActions.accepted"],
  [409, "IMPLEMENTATION_COMMITMENT_ALREADY_DECLINED", 't("proposalActions.declined")', "notifications.proposalActions.declined"],
] as const;

it("shows only localized, allowlisted proposal error feedback", async () => {
  assert.match(source, /resolveParticipantErrorMessage\(error, t\("proposalActions\.requestFailed"\), \{\s*byCode:/);
  assert.match(source, /useTranslations\("initiativeExperience\.states"\)/);
  assert.match(source, /const unavailable = tLifecycleState\("unavailable"\)/);
  assert.doesNotMatch(source, /\berror\.message\b/);

  for (const locale of ["en", "ar"]) {
    const { messages } = await loadUiMessagesForLocale(locale, [bundledUiMessagePackSource]);
    const t = createTranslator({
      locale,
      messages: messages as typeof englishMessages,
      onError(error) { throw error; },
    });
    const fallback = t("notifications.proposalActions.requestFailed");
    const byCode = Object.fromEntries(cases.map(([, code, , key]) => [code, t(key)]));
    const present = (error: unknown) => resolveParticipantErrorMessage(error, fallback, { byCode });

    for (const [status, code, copySource, key] of cases) {
      assert.ok(source.includes(`${code}: ${copySource},`));
      assert.notEqual(t(key), fallback);
      assert.equal(present(new ApiRequestError("private diagnostic", status, { code })), t(key));
    }

    for (const failure of [
      new ApiRequestError("private diagnostic", 500, { code: "IMPLEMENTATION_COMMITMENT_ALREADY_ACCEPTED" }),
      new ApiRequestError("private diagnostic", 409, { code: "UNKNOWN" }),
      new ApiRequestError("private diagnostic", 403),
      new Error("private diagnostic"),
    ]) {
      assert.equal(present(failure), fallback);
    }
  }
});

it("keeps the feedback and civic-record link visible after reconciling a resolved or unavailable proposal", () => {
  assert.match(source, /error && error !== resolvedLabel/);
  assert.match(source, /role="alert">\{error\}/);
  assert.match(source, /if \(resolution !== "pending"\) \{[\s\S]*?\{errorMessage\}[\s\S]*?\{relatedLink\}/);
});
