import { createMongoSnapshotPersistence } from "../../../infrastructure/mongodb/create-mongo-snapshot-persistence.js";
import { MONGO_COLLECTIONS } from "../../../infrastructure/mongodb/mongo-collections.js";
import type { Initiative } from "@hu/types";
import { isMongoPersistenceMode } from "../../../config/production-persistence-contract.js";

import {
  createEmptyInitiativePersistenceSnapshot,
  type InitiativePersistenceAdapter,
  type InitiativePersistenceSnapshot,
} from "./initiative-persistence.types.js";
import { replaceInitiativesPreservingFirstPublishedAt } from "./replace-initiatives-preserving-first-published-at.js";

const handles = createMongoSnapshotPersistence({
  createEmpty: createEmptyInitiativePersistenceSnapshot,
  bindings: [
    {
      collectionName: MONGO_COLLECTIONS.initiatives,
      idField: "initiativeId",
      select: (snapshot) => snapshot.initiatives as Record<string, object>,
      assign: (snapshot, records) => ({
        ...snapshot,
        initiatives: records as unknown as Record<string, Initiative>,
      }),
    },
  ],
  persistSnapshot: async (snapshot: InitiativePersistenceSnapshot) => {
    await replaceInitiativesPreservingFirstPublishedAt(
      snapshot.initiatives as unknown as Record<string, object>,
    );
  },
});

export function createMongoInitiativePersistenceAdapter(): InitiativePersistenceAdapter {
  return handles.adapter;
}

export async function hydrateInitiativeMongoPersistence(): Promise<void> {
  if (!isMongoPersistenceMode("INITIATIVE_PERSISTENCE")) {
    return;
  }

  await handles.hydrate();
}

export async function flushInitiativeMongoPersistence(): Promise<void> {
  if (!isMongoPersistenceMode("INITIATIVE_PERSISTENCE")) {
    return;
  }

  await handles.flush();
}

export async function awaitInitiativeMongoPersistence(): Promise<void> {
  if (isMongoPersistenceMode("INITIATIVE_PERSISTENCE")) {
    await handles.waitForPendingWrite();
  }
}
