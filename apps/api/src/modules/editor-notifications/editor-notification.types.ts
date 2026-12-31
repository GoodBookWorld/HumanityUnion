import type { EditorNotification } from "@hu/types";

export interface EditorNotificationListFilter {
  recipientParticipantId: string;
  countryCode: string;
  limit?: number;
  offset?: number;
}

export interface EditorNotificationPersistenceAdapter {
  readonly mode: "memory" | "mongodb";
  insertIfAbsent(notification: EditorNotification): Promise<boolean>;
  list(filter: EditorNotificationListFilter): Promise<EditorNotification[]>;
  countVisible(input: {
    recipientParticipantId: string;
    countryCode: string;
  }): Promise<number>;
  findById(editorNotificationId: string): Promise<EditorNotification | null>;
  dismissOwned(input: {
    editorNotificationId: string;
    recipientParticipantId: string;
    countryCode: string;
  }): Promise<boolean>;
  dismissAllOwned(input: {
    recipientParticipantId: string;
    countryCode: string;
  }): Promise<number>;
}

export const EDITOR_NOTIFICATION_DEFAULT_LIST_LIMIT = 50;
export const EDITOR_NOTIFICATION_MAX_LIST_LIMIT = 100;
export const EDITOR_NOTIFICATION_RETENTION_DAYS = 90;
