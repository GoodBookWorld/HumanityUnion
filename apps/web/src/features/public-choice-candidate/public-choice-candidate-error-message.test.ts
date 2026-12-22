import assert from "node:assert/strict";
import { test } from "node:test";
import { createTranslator } from "next-intl";

import { ApiRequestError } from "../../lib/api-client";
import { bundledUiMessagePackSource, loadUiMessagesForLocale } from "../i18n/load-ui-messages";
import { resolvePublicChoiceCandidateErrorMessage } from "./public-choice-candidate-error-message";

const diagnostic = "synthetic dependency diagnostic";
const submit = "initiativeExperience.publicChoice.candidateSubmit";
const intake = "initiativeExperience.publicChoice.candidateIntake";

async function translator(locale: "en" | "uk" | "ar") {
  const { messages } = await loadUiMessagesForLocale(locale, [bundledUiMessagePackSource]);
  return createTranslator({
    locale,
    messages,
    onError: (error) => { throw error; },
  });
}

function apiError(status: number, code: string) {
  return new ApiRequestError(diagnostic, status, { code });
}

test("resolves localized URL, limit, election state, and account messages", async () => {
  const cases = [
    [400, "PUBLIC_CHOICE_INFORMATION_PAGE_URL_INVALID", `${submit}.invalidInformationPageUrl`],
    [409, "PUBLIC_CHOICE_CANDIDATE_LIMIT_REACHED", `${submit}.atLimit`],
    [400, "PUBLIC_CHOICE_CANDIDATE_SUBMISSION_CLOSED", `${intake}.resultsExpired`],
    [403, "PUBLIC_CHOICE_ELECTION_BLOCKED", `${intake}.electionBlocked`],
    [403, "EMAIL_VERIFICATION_REQUIRED", "auth.confirmYourEmail"],
    [403, "AUTHENTICATION_REQUIRED", "initiativeExperience.petitionSignature.errors.signInAgain"],
  ] as const;
  for (const locale of ["en", "uk", "ar"] as const) {
    const t = await translator(locale);
    for (const [status, code, key] of cases) {
      assert.equal(resolvePublicChoiceCandidateErrorMessage(apiError(status, code), t, "save"), t(key));
    }
    assert.equal(
      resolvePublicChoiceCandidateErrorMessage(new ApiRequestError(diagnostic, 401), t, "delete"),
      t("initiativeExperience.petitionSignature.errors.signInAgain"),
    );
  }
});

test("keeps actionable access and vote-safety guidance without trusting error text", async () => {
  const t = await translator("en");
  assert.equal(
    resolvePublicChoiceCandidateErrorMessage(apiError(403, "PUBLIC_CHOICE_CANDIDATE_FORBIDDEN"), t, "save"),
    "You do not have access to modify this candidate.",
  );
  assert.equal(
    resolvePublicChoiceCandidateErrorMessage(apiError(403, "PUBLIC_CHOICE_CANDIDATE_BLOCKED"), t, "delete"),
    "This candidate has been blocked by an administrator. Please contact the administrator.",
  );
  assert.equal(
    resolvePublicChoiceCandidateErrorMessage(apiError(409, "PUBLIC_CHOICE_CANDIDATE_HAS_VOTES"), t, "delete"),
    "This candidate cannot be deleted after voting has started. Contact the election author or administrator.",
  );
  assert.equal(
    resolvePublicChoiceCandidateErrorMessage(apiError(400, "PUBLIC_CHOICE_CANDIDATE_NAME_REQUIRED"), t, "save"),
    t(`${submit}.errors.nameRequired`),
  );
  const addedKey = `${submit}.errors.hasVotes`;
  const withTranslation = Object.assign(
    (key: string) => key === addedKey ? "Localized vote-safety guidance" : t(key),
    { has: (key: string) => key === addedKey || t.has(key) },
  );
  assert.equal(
    resolvePublicChoiceCandidateErrorMessage(apiError(409, "PUBLIC_CHOICE_CANDIDATE_HAS_VOTES"), withTranslation, "delete"),
    "Localized vote-safety guidance",
  );
});

test("save and delete use their localized fallback for unknown or server failures", async () => {
  const t = await translator("uk");
  for (const error of [
    new Error(diagnostic),
    diagnostic,
    new ApiRequestError("Information page must be a valid http or https URL.", 400),
    apiError(403, "UNKNOWN_CODE"),
    apiError(409, "constructor"),
    apiError(500, "PUBLIC_CHOICE_INFORMATION_PAGE_URL_INVALID"),
    apiError(503, "PUBLIC_CHOICE_CANDIDATE_HAS_VOTES"),
  ]) {
    assert.equal(resolvePublicChoiceCandidateErrorMessage(error, t, "save"), t(`${submit}.saveFailed`));
    assert.equal(resolvePublicChoiceCandidateErrorMessage(error, t, "delete"), t(`${submit}.deleteFailed`));
  }
});
