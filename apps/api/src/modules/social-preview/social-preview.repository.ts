import type { PublicSocialImage } from "@hu/types";
import { MongoServerError } from "mongodb";

import { MONGO_COLLECTIONS } from "../../infrastructure/mongodb/mongo-collections.js";
import { isMongoConfigured } from "../../infrastructure/mongodb/mongo-config.js";
import { getMongoCollection } from "../../infrastructure/mongodb/mongo-database.js";
import { socialPreviewSourceKey } from "./social-preview-source.js";

interface SocialPreviewRecord {
  _id: string;
  image: PublicSocialImage;
  kind: "reuse" | "derivative";
}

function collection() {
  return getMongoCollection<SocialPreviewRecord>(MONGO_COLLECTIONS.initiativeSocialPreviews);
}

export async function readPreparedSocialPreview(source: string): Promise<SocialPreviewRecord | null> {
  if (!isMongoConfigured()) return null;
  return collection().findOne({ _id: socialPreviewSourceKey(source) }, { maxTimeMS: 1000 });
}

export async function savePreparedSocialPreview(
  source: string,
  record: Pick<SocialPreviewRecord, "image" | "kind">,
): Promise<void> {
  try {
    await collection().updateOne(
      { _id: socialPreviewSourceKey(source) },
      { $setOnInsert: record },
      { upsert: true },
    );
  } catch (error) {
    if (!(error instanceof MongoServerError && error.code === 11000)) throw error;
    // Another producer completed the same immutable source while we were working.
  }
}
