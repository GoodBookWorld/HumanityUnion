import type { EditorNotification } from "@hu/types";

import { MONGO_COLLECTIONS } from "../../../infrastructure/mongodb/mongo-collections.js";
import { isMongoConfigured } from "../../../infrastructure/mongodb/mongo-config.js";
import { connectMongoClient } from "../../../infrastructure/mongodb/mongo-connection.js";
import { getMongoCollection } from "../../../infrastructure/mongodb/mongo-database.js";
import type {
  EditorNotificationListFilter,
  EditorNotificationPersistenceAdapter,
} from "../editor-notification.types.js";
import { EDITOR_NOTIFICATION_DEFAULT_LIST_LIMIT } from "../editor-notification.types.js";

interface EditorNotificationDocument extends EditorNotification {
  _id?: string;
}

async function ensureMongoReady(): Promise<void> {
  if (!isMongoConfigured()) {
    throw new Error("MongoDB is required for Editor notification persistence.");
  }
  await connectMongoClient();
}

function stripDocument(document: EditorNotificationDocument): EditorNotification {
  const { _id: _ignored, ...record } = document;
  return record;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: number }).code === 11000
  );
}

export class MongoEditorNotificationPersistenceAdapter
  implements EditorNotificationPersistenceAdapter
{
  readonly mode = "mongodb" as const;

  async insertIfAbsent(notification: EditorNotification): Promise<boolean> {
    await ensureMongoReady();
    const collection = getMongoCollection<EditorNotificationDocument>(
      MONGO_COLLECTIONS.editorNotifications,
    );
    try {
      await collection.insertOne(notification);
      return true;
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        return false;
      }
      throw error;
    }
  }

  async list(filter: EditorNotificationListFilter): Promise<EditorNotification[]> {
    await ensureMongoReady();
    const collection = getMongoCollection<EditorNotificationDocument>(
      MONGO_COLLECTIONS.editorNotifications,
    );
    const offset = filter.offset ?? 0;
    const limit = filter.limit ?? EDITOR_NOTIFICATION_DEFAULT_LIST_LIMIT;
    const docs = await collection
      .find({
        recipientParticipantId: filter.recipientParticipantId,
        countryCode: filter.countryCode,
        dismissedAt: { $exists: false },
      })
      .sort({ createdAt: -1 })
      .skip(offset)
      .limit(limit)
      .toArray();
    return docs.map(stripDocument);
  }

  async countVisible(input: {
    recipientParticipantId: string;
    countryCode: string;
  }): Promise<number> {
    await ensureMongoReady();
    const collection = getMongoCollection<EditorNotificationDocument>(
      MONGO_COLLECTIONS.editorNotifications,
    );
    return collection.countDocuments({
      recipientParticipantId: input.recipientParticipantId,
      countryCode: input.countryCode,
      dismissedAt: { $exists: false },
    });
  }

  async findById(editorNotificationId: string): Promise<EditorNotification | null> {
    await ensureMongoReady();
    const collection = getMongoCollection<EditorNotificationDocument>(
      MONGO_COLLECTIONS.editorNotifications,
    );
    const doc = await collection.findOne({ editorNotificationId });
    return doc ? stripDocument(doc) : null;
  }

  async dismissOwned(input: {
    editorNotificationId: string;
    recipientParticipantId: string;
    countryCode: string;
  }): Promise<boolean> {
    await ensureMongoReady();
    const collection = getMongoCollection<EditorNotificationDocument>(
      MONGO_COLLECTIONS.editorNotifications,
    );
    const result = await collection.updateOne(
      {
        editorNotificationId: input.editorNotificationId,
        recipientParticipantId: input.recipientParticipantId,
        countryCode: input.countryCode,
      },
      { $set: { dismissedAt: new Date().toISOString() } },
    );
    return (result.matchedCount ?? 0) > 0;
  }

  async dismissAllOwned(input: {
    recipientParticipantId: string;
    countryCode: string;
  }): Promise<number> {
    await ensureMongoReady();
    const collection = getMongoCollection<EditorNotificationDocument>(
      MONGO_COLLECTIONS.editorNotifications,
    );
    const result = await collection.updateMany(
      {
        recipientParticipantId: input.recipientParticipantId,
        countryCode: input.countryCode,
        dismissedAt: { $exists: false },
      },
      { $set: { dismissedAt: new Date().toISOString() } },
    );
    return result.modifiedCount ?? 0;
  }
}

export function createMongoEditorNotificationPersistenceAdapter(): MongoEditorNotificationPersistenceAdapter {
  return new MongoEditorNotificationPersistenceAdapter();
}
