import type { EditorNotification } from "@hu/types";

import type {
  EditorNotificationListFilter,
  EditorNotificationPersistenceAdapter,
} from "../editor-notification.types.js";
import { EDITOR_NOTIFICATION_DEFAULT_LIST_LIMIT } from "../editor-notification.types.js";

export class MemoryEditorNotificationPersistenceAdapter
  implements EditorNotificationPersistenceAdapter
{
  readonly mode = "memory" as const;
  private notifications = new Map<string, EditorNotification>();

  async insertIfAbsent(notification: EditorNotification): Promise<boolean> {
    for (const existing of this.notifications.values()) {
      if (
        existing.recipientParticipantId === notification.recipientParticipantId &&
        existing.sourceEventId === notification.sourceEventId
      ) {
        return false;
      }
    }
    this.notifications.set(notification.editorNotificationId, structuredClone(notification));
    return true;
  }

  async list(filter: EditorNotificationListFilter): Promise<EditorNotification[]> {
    const items = [...this.notifications.values()].filter(
      (row) =>
        row.recipientParticipantId === filter.recipientParticipantId &&
        row.countryCode === filter.countryCode &&
        !row.dismissedAt,
    );
    items.sort(
      (left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime(),
    );
    const offset = filter.offset ?? 0;
    const limit = filter.limit ?? EDITOR_NOTIFICATION_DEFAULT_LIST_LIMIT;
    return items.slice(offset, offset + limit).map((row) => structuredClone(row));
  }

  async countVisible(input: {
    recipientParticipantId: string;
    countryCode: string;
  }): Promise<number> {
    return [...this.notifications.values()].filter(
      (row) =>
        row.recipientParticipantId === input.recipientParticipantId &&
        row.countryCode === input.countryCode &&
        !row.dismissedAt,
    ).length;
  }

  async findById(editorNotificationId: string): Promise<EditorNotification | null> {
    const row = this.notifications.get(editorNotificationId);
    return row ? structuredClone(row) : null;
  }

  async dismissOwned(input: {
    editorNotificationId: string;
    recipientParticipantId: string;
    countryCode: string;
  }): Promise<boolean> {
    const existing = this.notifications.get(input.editorNotificationId);
    if (
      !existing ||
      existing.recipientParticipantId !== input.recipientParticipantId ||
      existing.countryCode !== input.countryCode
    ) {
      return false;
    }
    if (!existing.dismissedAt) {
      this.notifications.set(input.editorNotificationId, {
        ...existing,
        dismissedAt: new Date().toISOString(),
      });
    }
    return true;
  }

  async dismissAllOwned(input: {
    recipientParticipantId: string;
    countryCode: string;
  }): Promise<number> {
    let dismissed = 0;
    const now = new Date().toISOString();
    for (const [id, row] of this.notifications.entries()) {
      if (
        row.recipientParticipantId === input.recipientParticipantId &&
        row.countryCode === input.countryCode &&
        !row.dismissedAt
      ) {
        this.notifications.set(id, { ...row, dismissedAt: now });
        dismissed += 1;
      }
    }
    return dismissed;
  }

  clearForTests(): void {
    this.notifications.clear();
  }
}

let sharedMemoryAdapter: MemoryEditorNotificationPersistenceAdapter | null = null;

export function createMemoryEditorNotificationPersistenceAdapter(): MemoryEditorNotificationPersistenceAdapter {
  if (!sharedMemoryAdapter) {
    sharedMemoryAdapter = new MemoryEditorNotificationPersistenceAdapter();
  }
  return sharedMemoryAdapter;
}

export function resetMemoryEditorNotificationPersistenceForTests(): void {
  if (sharedMemoryAdapter) {
    sharedMemoryAdapter.clearForTests();
  }
}
