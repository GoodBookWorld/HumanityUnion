import type { Document, Filter } from "mongodb";

import { MONGO_COLLECTIONS } from "../../../infrastructure/mongodb/mongo-collections.js";
import { getMongoCollection } from "../../../infrastructure/mongodb/mongo-database.js";

import { isValidPublicationTimestamp } from "../resolve-first-published-at.js";

/**
 * Whole-document initiative replacement that cannot erase a stored
 * first publication timestamp.
 *
 * MongoDB applies each update atomically. When the stored document already
 * has a timestamp `$dateFromString` accepts, that value is kept and the
 * incoming document's `firstPublishedAt` is ignored. A stale snapshot that
 * omits the field, or that carries a different timestamp, therefore cannot
 * replace the original. Two concurrent first writes serialize on the
 * document: the first committed timestamp is the one later writers keep.
 *
 * A stored lifecycle phase is also kept when the incoming snapshot carries
 * an earlier phase. Draft, published, projected, and archived move only
 * forward on this path, so a stale snapshot cannot return a projected
 * initiative to draft or published, or return an archived initiative to
 * projected. Forward transitions, including projected to archived, still
 * apply. A stored, published Public Choice ballot mode (including an omitted
 * legacy value) also wins over later or stale snapshots. Initiative ids absent
 * from the snapshot are still deleted.
 */
export async function replaceInitiativesPreservingFirstPublishedAt(
  records: Record<string, object>,
): Promise<void> {
  const collection = getMongoCollection(MONGO_COLLECTIONS.initiatives);
  const ids = Object.keys(records);

  if (ids.length === 0) {
    await collection.deleteMany({});
    return;
  }

  await collection.deleteMany({
    _id: { $nin: ids },
  } as unknown as Filter<Document>);

  const operations = ids.map((id) => {
    const incoming = withoutUndefined({
      ...(records[id] as Record<string, unknown>),
      _id: id,
      initiativeId: id,
    });
    const incomingFirstPublishedAt = isValidPublicationTimestamp(incoming.firstPublishedAt)
      ? incoming.firstPublishedAt
      : undefined;
    delete incoming.firstPublishedAt;

    const replacement = incomingFirstPublishedAt
      ? { ...incoming, firstPublishedAt: incomingFirstPublishedAt }
      : incoming;
    const incomingPhase =
      typeof incoming.lifecyclePhase === "string" ? incoming.lifecyclePhase : "";
    const preservedFields = {
      lifecyclePhase: {
        $cond: [
          { $gt: [storedLifecycleRank(), lifecycleRank(incomingPhase)] },
          "$$ROOT.lifecyclePhase",
          incomingPhase || "$$ROOT.lifecyclePhase",
        ],
      },
    };
    const storedHasPublishedAt = {
      $ne: [
        {
          $dateFromString: {
            dateString: { $ifNull: ["$$ROOT.firstPublishedAt", ""] },
            onError: null,
            onNull: null,
          },
        },
        null,
      ],
    };
    const preservedBallotMode = {
      $cond: [
        {
          $and: [
            { $eq: ["$$ROOT.lifecycleProfile", "PUBLIC_CHOICE"] },
            { $or: [storedHasPublishedAt, { $gt: [storedLifecycleRank(), 0] }] },
          ],
        },
        {
          metadata: {
            $setField: {
              field: "ballotMode",
              input: { $literal: incoming.metadata ?? {} },
              value: { $ifNull: ["$$ROOT.metadata.ballotMode", "$$REMOVE"] },
            },
          },
        },
        {},
      ],
    };

    return {
      updateOne: {
        filter: { _id: id } as unknown as Filter<Document>,
        update: [
          {
            $replaceWith: {
              $cond: [
                storedHasPublishedAt,
                {
                  $mergeObjects: [
                    replacement,
                    { firstPublishedAt: "$$ROOT.firstPublishedAt" },
                    preservedFields,
                    preservedBallotMode,
                  ],
                },
                { $mergeObjects: [replacement, preservedFields, preservedBallotMode] },
              ],
            },
          },
        ],
        upsert: true,
      },
    };
  });

  await collection.bulkWrite(operations, { ordered: false });
}

const LIFECYCLE_RANK: Record<string, number> = {
  draft: 0,
  published: 1,
  projected: 2,
  archived: 3,
};

function lifecycleRank(phase: string): number {
  return LIFECYCLE_RANK[phase] ?? 0;
}

function storedLifecycleRank(): Document {
  return {
    $switch: {
      branches: [
        { case: { $eq: ["$$ROOT.lifecyclePhase", "published"] }, then: 1 },
        { case: { $eq: ["$$ROOT.lifecyclePhase", "projected"] }, then: 2 },
        { case: { $eq: ["$$ROOT.lifecyclePhase", "archived"] }, then: 3 },
      ],
      default: 0,
    },
  };
}

function withoutUndefined(record: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (value !== undefined) {
      next[key] = value;
    }
  }
  return next;
}
