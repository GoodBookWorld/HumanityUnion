import type { AdminConditionDedupeKey } from "@hu/types";

import { MONGO_COLLECTIONS } from "../../../infrastructure/mongodb/mongo-collections.js";
import { isMongoConfigured } from "../../../infrastructure/mongodb/mongo-config.js";
import { connectMongoClient } from "../../../infrastructure/mongodb/mongo-connection.js";
import { getMongoCollection } from "../../../infrastructure/mongodb/mongo-database.js";
import { resolvePersistenceMode } from "../../../config/production-persistence-contract.js";
import type {
  AdminOperationalIncident,
  AdminOperationalIncidentStore,
} from "./admin-operational-incident.types.js";

interface IncidentDocument extends AdminOperationalIncident {
  _id?: string;
}

class MemoryAdminOperationalIncidentStore implements AdminOperationalIncidentStore {
  private rows = new Map<string, AdminOperationalIncident>();

  async findByDedupeKey(dedupeKey: AdminConditionDedupeKey): Promise<AdminOperationalIncident | null> {
    const row = this.rows.get(dedupeKey);
    return row ? structuredClone(row) : null;
  }

  async upsert(incident: AdminOperationalIncident): Promise<void> {
    this.rows.set(incident.dedupeKey, structuredClone(incident));
  }

  async openIfClear(incident: AdminOperationalIncident): Promise<AdminOperationalIncident> {
    const existing = this.rows.get(incident.dedupeKey);
    if (existing?.state === "active") {
      return structuredClone(existing);
    }
    this.rows.set(incident.dedupeKey, structuredClone(incident));
    return structuredClone(incident);
  }

  async recoverIfActiveEpisode(
    dedupeKey: AdminConditionDedupeKey,
    incidentId: string,
    recovered: AdminOperationalIncident,
  ): Promise<boolean> {
    const existing = this.rows.get(dedupeKey);
    if (!existing || existing.incidentId !== incidentId || existing.state !== "active") {
      return false;
    }
    this.rows.set(dedupeKey, structuredClone(recovered));
    return true;
  }

  async updateIfActiveEpisode(incident: AdminOperationalIncident): Promise<boolean> {
    const existing = this.rows.get(incident.dedupeKey);
    if (
      !existing ||
      existing.incidentId !== incident.incidentId ||
      existing.state !== "active"
    ) {
      return false;
    }
    this.rows.set(incident.dedupeKey, structuredClone(incident));
    return true;
  }

  clearForTests(): void {
    this.rows.clear();
  }
}

class MongoAdminOperationalIncidentStore implements AdminOperationalIncidentStore {
  async findByDedupeKey(dedupeKey: AdminConditionDedupeKey): Promise<AdminOperationalIncident | null> {
    if (!isMongoConfigured()) {
      return null;
    }
    await connectMongoClient();
    const collection = getMongoCollection<IncidentDocument>(
      MONGO_COLLECTIONS.adminOperationalIncidents,
    );
    const doc = await collection.findOne({ dedupeKey });
    if (!doc) {
      return null;
    }
    const { _id: _ignored, ...row } = doc;
    return row;
  }

  async upsert(incident: AdminOperationalIncident): Promise<void> {
    if (!isMongoConfigured()) {
      return;
    }
    await connectMongoClient();
    const collection = getMongoCollection<IncidentDocument>(
      MONGO_COLLECTIONS.adminOperationalIncidents,
    );
    await collection.updateOne(
      { dedupeKey: incident.dedupeKey },
      { $set: incident },
      { upsert: true },
    );
  }

  async openIfClear(incident: AdminOperationalIncident): Promise<AdminOperationalIncident> {
    if (!isMongoConfigured()) {
      return incident;
    }
    await connectMongoClient();
    const collection = getMongoCollection<IncidentDocument>(
      MONGO_COLLECTIONS.adminOperationalIncidents,
    );
    const replaced = await collection.findOneAndUpdate(
      { dedupeKey: incident.dedupeKey, state: "recovered" },
      { $set: incident, $unset: { recoveredAt: "" } },
      { returnDocument: "after" },
    );
    if (replaced) {
      const { _id: _ignored, ...row } = replaced;
      return row;
    }

    try {
      await collection.insertOne(incident);
      return incident;
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        (error as { code?: number }).code === 11000
      ) {
        const stored = await this.findByDedupeKey(incident.dedupeKey);
        if (stored) {
          return stored;
        }
      }
      throw error;
    }
  }

  async recoverIfActiveEpisode(
    dedupeKey: AdminConditionDedupeKey,
    incidentId: string,
    recovered: AdminOperationalIncident,
  ): Promise<boolean> {
    if (!isMongoConfigured()) {
      return false;
    }
    await connectMongoClient();
    const collection = getMongoCollection<IncidentDocument>(
      MONGO_COLLECTIONS.adminOperationalIncidents,
    );
    const result = await collection.updateOne(
      { dedupeKey, incidentId, state: "active" },
      { $set: recovered },
    );
    return (result.modifiedCount ?? 0) > 0;
  }

  async updateIfActiveEpisode(incident: AdminOperationalIncident): Promise<boolean> {
    if (!isMongoConfigured()) {
      return false;
    }
    await connectMongoClient();
    const collection = getMongoCollection<IncidentDocument>(
      MONGO_COLLECTIONS.adminOperationalIncidents,
    );
    const result = await collection.updateOne(
      {
        dedupeKey: incident.dedupeKey,
        incidentId: incident.incidentId,
        state: "active",
      },
      { $set: incident },
    );
    return (result.matchedCount ?? 0) > 0;
  }
}

let memoryStore: MemoryAdminOperationalIncidentStore | null = null;
let cachedStore: AdminOperationalIncidentStore | null = null;

export function resolveAdminOperationalIncidentStore(): AdminOperationalIncidentStore {
  if (cachedStore) {
    return cachedStore;
  }
  const mode = resolvePersistenceMode("ADMIN_NOTIFICATION_PERSISTENCE", "memory");
  if (mode === "mongodb") {
    cachedStore = new MongoAdminOperationalIncidentStore();
  } else {
    if (!memoryStore) {
      memoryStore = new MemoryAdminOperationalIncidentStore();
    }
    cachedStore = memoryStore;
  }
  return cachedStore;
}

export function resetAdminOperationalIncidentStoreForTests(): void {
  cachedStore = null;
  if (memoryStore) {
    memoryStore.clearForTests();
  }
}
