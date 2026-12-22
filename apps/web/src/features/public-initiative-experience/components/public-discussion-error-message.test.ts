import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createTranslator } from "next-intl";
import { ApiRequestError } from "../../../lib/api-client";
import messages from "../../i18n/messages/en.json";
import {
  resolveCollaborationActionError,
  resolveDiscussionCommentSaveError,
} from "./public-discussion-error-message";

const diagnostic = "synthetic dependency diagnostic: please wait; Initiative not found.";
const discussion = messages.initiativeExperience.collaboration.discussion;
const translate = createTranslator({ locale: "en", messages, onError: (error) => { throw error; } });
type EnglishMessageKey = Parameters<typeof translate>[0];
const t = Object.assign(
  (key: string) => translate(key as EnglishMessageKey),
  { has: (key: string) => translate.has(key as EnglishMessageKey) },
);
const injectedMessages: Record<string, string> = {
  "initiativeExperience.collaboration.discussion.collaborationAccountRestricted": "localized account restriction",
  "initiativeExperience.collaboration.discussion.collaborationAccessDenied": "localized permission denial",
  "initiativeExperience.collaboration.discussion.collaborationChanged": "localized refresh guidance",
  "initiativeExperience.collaboration.discussion.commentRateLimited": "localized cooldown guidance",
  "initiativeExperience.collaboration.discussion.commentTooLong": "localized length guidance",
  "initiativeExperience.collaboration.discussion.commentInvalidCharacters": "localized character guidance",
};
const withStatusCopy = Object.assign(
  (key: string) => injectedMessages[key] ?? t(key),
  { has: (key: string) => Object.hasOwn(injectedMessages, key) || t.has(key) },
);
const withoutStatusCopy = Object.assign(
  (key: string) => t(key),
  { has: (key: string) => !Object.hasOwn(injectedMessages, key) && t.has(key) },
);

describe("Public Discussion participant errors", () => {
  it("uses localized sign-in, email, access, and stale-state copy for recognized outcomes", () => {
    const signInAgain = messages.initiativeExperience.petitionSignature.errors.signInAgain;
    for (const [status, code, expected] of [
      [401, undefined, signInAgain],
      [400, "AUTHENTICATION_REQUIRED", signInAgain],
      [403, "EMAIL_VERIFICATION_REQUIRED", messages.auth.confirmYourEmail],
      [403, "ACCOUNT_ACCESS_SUSPENDED", "localized account restriction"],
      [403, "COLLABORATION_REVIEW_FORBIDDEN", "localized permission denial"],
      [400, "COLLABORATION_INVITATION_NOT_PENDING", "localized refresh guidance"],
      [404, "COLLABORATION_REQUEST_NOT_FOUND", "localized refresh guidance"],
      [409, "COLLABORATION_REQUEST_NOT_PENDING", "localized refresh guidance"],
    ] as const) {
      assert.equal(
        resolveCollaborationActionError(new ApiRequestError(diagnostic, status, { code }), withStatusCopy, "actionFailed"),
        expected,
      );
    }
  });

  it("uses the action's own fallback for unexpected failures and unavailable optional copy", () => {
    for (const fallback of ["actionFailed", "requestUpdateFailed", "invitationAcceptFailed"] as const) {
      for (const error of [
        new Error(diagnostic),
        diagnostic,
        new ApiRequestError(diagnostic, 0),
        new ApiRequestError(diagnostic, 400),
        new ApiRequestError(diagnostic, 403, { code: "__proto__" }),
        new ApiRequestError(diagnostic, 500, { code: "EMAIL_VERIFICATION_REQUIRED" }),
        new ApiRequestError(diagnostic, 503),
      ]) {
        assert.equal(resolveCollaborationActionError(error, withStatusCopy, fallback), discussion[fallback]);
      }
      assert.equal(
        resolveCollaborationActionError(
          new ApiRequestError(diagnostic, 409, { code: "COLLABORATION_REQUEST_NOT_PENDING" }),
          withoutStatusCopy,
          fallback,
        ),
        discussion[fallback],
      );
    }
  });

  it("uses safe fallback copy for uncoded responses regardless of the diagnostic text", () => {
    for (const [status, detail, expected] of [
      [403, "Confirm your email address before posting comments.", discussion.commentingUnavailable],
      [403, "Your account is restricted and cannot post comments.", discussion.commentingUnavailable],
      [403, `${diagnostic} Confirm your email address before posting comments.`, discussion.commentingUnavailable],
      [400, "Comment cannot be empty.", discussion.commentSaveFailed],
      [400, "Comment cannot exceed 2000 characters.", discussion.commentSaveFailed],
      [400, "Comment contains invalid characters.", discussion.commentSaveFailed],
      [400, `${diagnostic} Comment cannot exceed 2000 characters.`, discussion.commentSaveFailed],
      [400, diagnostic, discussion.commentSaveFailed],
      [500, "Comment contains invalid characters.", discussion.commentSaveFailed],
      [500, diagnostic, discussion.commentSaveFailed],
    ] as const) {
      assert.deepEqual(resolveDiscussionCommentSaveError(new ApiRequestError(detail, status), withStatusCopy), {
        variant: "error", message: expected,
      });
    }
    assert.deepEqual(resolveDiscussionCommentSaveError(new Error(diagnostic), t), {
      variant: "error", message: discussion.commentSaveFailed,
    });
  });

  it("uses the comment response status, not text, to display a localized cooldown warning", () => {
    const rateLimit = new ApiRequestError("Diagnostic without public cooldown wording", 429);
    assert.deepEqual(resolveDiscussionCommentSaveError(rateLimit, withStatusCopy), {
      variant: "warning", message: "localized cooldown guidance",
    });
    assert.deepEqual(resolveDiscussionCommentSaveError(rateLimit, withoutStatusCopy), {
      variant: "warning", message: discussion.commentSaveFailed,
    });
  });

  it("uses typed comment errors even when the API text differs from the legacy responses", () => {
    for (const [status, code, message, variant] of [
      [403, "EMAIL_VERIFICATION_REQUIRED", discussion.confirmEmail, "error"],
      [400, "COMMENT_REQUIRED", discussion.enterComment, "error"],
      [400, "COMMENT_TOO_LONG", "localized length guidance", "error"],
      [400, "COMMENT_INVALID_CHARACTERS", "localized character guidance", "error"],
      [400, "COMMENT_CONTENT_NOT_ALLOWED", discussion.commentRevise, "error"],
      [429, "COMMENT_RATE_LIMITED", "localized cooldown guidance", "warning"],
    ] as const) {
      assert.deepEqual(
        resolveDiscussionCommentSaveError(new ApiRequestError(diagnostic, status, { code }), withStatusCopy),
        { variant, message },
      );
    }
  });
});
