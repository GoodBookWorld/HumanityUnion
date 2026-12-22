const notificationRequestFailures = {
  NOTIFICATION_NOT_FOUND: { status: 404, message: "Notification not found." },
  NOTIFICATION_FORBIDDEN: { status: 403, message: "You do not have access to this notification." },
  NOTIFICATION_NOT_ARCHIVED: { status: 400, message: "Only an archived notification can be deleted." },
} as const;

export class NotificationRequestError extends Error {
  readonly status: 400 | 403 | 404;

  constructor(readonly code: keyof typeof notificationRequestFailures) {
    const { message, status } = notificationRequestFailures[code];
    super(message);
    this.name = "NotificationRequestError";
    this.status = status;
  }
}
