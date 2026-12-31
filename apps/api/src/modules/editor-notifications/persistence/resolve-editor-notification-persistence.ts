import { isMongoConfigured } from "../../../infrastructure/mongodb/mongo-config.js";
import type { EditorNotificationPersistenceAdapter } from "../editor-notification.types.js";
import { createMemoryEditorNotificationPersistenceAdapter } from "./editor-notification-memory.persistence.js";
import { createMongoEditorNotificationPersistenceAdapter } from "./editor-notification-mongo.persistence.js";

let cachedAdapter: EditorNotificationPersistenceAdapter | null = null;

/** No new environment key: Mongo when configured, otherwise isolated memory. */
export function resolveEditorNotificationPersistenceAdapter(): EditorNotificationPersistenceAdapter {
  if (cachedAdapter) {
    return cachedAdapter;
  }
  cachedAdapter = isMongoConfigured()
    ? createMongoEditorNotificationPersistenceAdapter()
    : createMemoryEditorNotificationPersistenceAdapter();
  return cachedAdapter;
}

export function resetEditorNotificationPersistenceResolverForTests(): void {
  cachedAdapter = null;
}

export function setEditorNotificationPersistenceAdapterForTests(
  adapter: EditorNotificationPersistenceAdapter | null,
): void {
  cachedAdapter = adapter;
}
