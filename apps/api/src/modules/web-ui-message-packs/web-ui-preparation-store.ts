import { MongoServerError } from "mongodb";

import { MONGO_COLLECTIONS } from "../../infrastructure/mongodb/mongo-collections.js";
import { getMongoCollection } from "../../infrastructure/mongodb/mongo-database.js";
import type { WebUiPreparationLedger } from "./web-ui-preparation-contract.js";

const ID = "packaged-web-ui";
const WRITE_CONCERN = { w: "majority", j: true } as const;

type PreparationDocument = WebUiPreparationLedger & { readonly _id: string };

function collection() {
  return getMongoCollection<PreparationDocument>(MONGO_COLLECTIONS.webUiPreparationLedger);
}

function isValidRevision(revision: number): boolean {
  return Number.isSafeInteger(revision) && revision > 0;
}

/** Returns null only when no majority-visible ledger exists. */
export async function readWebUiPreparationLedger(): Promise<WebUiPreparationLedger | null> {
  const document = await collection().findOne({ _id: ID }, {
    readConcern: { level: "majority" },
    readPreference: "primary",
  });
  if (!document) return null;

  const { revision, active, history, outputs } = document;
  if (!isValidRevision(revision) || !Array.isArray(history) || !Array.isArray(outputs) ||
      (active !== null && (typeof active !== "object" || Array.isArray(active)))) {
    throw new Error("Malformed WEB_UI preparation ledger.");
  }
  return { revision, active, history, outputs };
}

/**
 * Commits run state, reservations, and outputs as one document. False means a
 * revision conflict; an unavailable store or uncertain write rejects instead.
 */
export async function compareAndSetWebUiPreparationLedger(
  expectedRevision: number | null,
  next: Omit<WebUiPreparationLedger, "revision">,
): Promise<boolean> {
  if (expectedRevision !== null &&
      (!isValidRevision(expectedRevision) || expectedRevision === Number.MAX_SAFE_INTEGER)) {
    throw new RangeError("Invalid expected WEB_UI preparation ledger revision.");
  }
  const document: PreparationDocument = {
    _id: ID,
    revision: (expectedRevision ?? 0) + 1,
    active: next.active,
    history: next.history,
    outputs: next.outputs,
  };
  const ledgers = collection();
  if (expectedRevision === null) {
    try {
      const { acknowledged } = await ledgers.insertOne(document, { writeConcern: WRITE_CONCERN });
      if (!acknowledged) throw new Error("WEB_UI preparation ledger write was not acknowledged.");
      return true;
    } catch (error) {
      if (error instanceof MongoServerError && error.code === 11000 && error.keyValue?._id === ID) {
        return false;
      }
      throw error;
    }
  }

  const { acknowledged, matchedCount } = await ledgers.replaceOne(
    { _id: ID, revision: expectedRevision },
    document,
    { writeConcern: WRITE_CONCERN },
  );
  if (!acknowledged) throw new Error("WEB_UI preparation ledger write was not acknowledged.");
  return matchedCount === 1;
}
