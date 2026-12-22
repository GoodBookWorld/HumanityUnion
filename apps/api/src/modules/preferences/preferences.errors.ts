import { AuthValidationError } from "../auth/auth.errors.js";

export class PreferencesValidationError extends Error {
  constructor(message: string, readonly code = "PREFERENCES_INVALID") {
    super(message);
    this.name = "PreferencesValidationError";
  }
}

export class NotificationEmailVerificationError extends AuthValidationError {
  constructor(
    message: string,
    readonly code: "NOTIFICATION_EMAIL_CODE_INVALID" | "NOTIFICATION_EMAIL_CODE_EXPIRED" | "NOTIFICATION_EMAIL_CODE_REISSUE",
  ) {
    super(message);
    this.name = "NotificationEmailVerificationError";
  }
}

export class PreferencesNotFoundError extends Error {
  constructor() {
    super("Member preferences not found.");
    this.name = "PreferencesNotFoundError";
  }
}

export class PreferencesPersistenceUnavailableError extends Error {
  constructor() {
    super("Member preferences persistence is unavailable.");
    this.name = "PreferencesPersistenceUnavailableError";
  }
}
