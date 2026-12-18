/**
 * Owner-operated backfill from the API Render Shell. Inherit the service's
 * environment as-is; this script does not read local .env files, hydrate
 * stores, initialize indexes, or start the API / outbox.
 */
import { MONGO_COLLECTIONS } from "../infrastructure/mongodb/mongo-collections.js";
import { isMongoConfigured } from "../infrastructure/mongodb/mongo-config.js";
import { connectMongoClient, disconnectMongoClient } from "../infrastructure/mongodb/mongo-connection.js";
import { getMongoCollection } from "../infrastructure/mongodb/mongo-database.js";
import { resolveMediaStorageProviderName } from "../modules/media-upload/media-object-storage.js";
import { resolveR2MediaStorageConfig } from "../modules/media-upload/r2-media.provider.js";
import { getSeoPageOverrideByPageId } from "../modules/seo-page-overrides/persistence/seo-page-overrides.repository.js";
import {
  parseSocialPreviewBackfillArgs,
  runSocialPreviewBackfill,
  SOCIAL_PREVIEW_BACKFILL_USAGE,
  type SocialPreviewBackfillRow,
} from "../modules/social-preview/social-preview-backfill.js";
import { prepareAndStoreSocialPreview } from "../modules/social-preview/social-preview.service.js";

async function main(): Promise<void> {
  let options: ReturnType<typeof parseSocialPreviewBackfillArgs>;
  try {
    options = parseSocialPreviewBackfillArgs(process.argv.slice(2));
    if (!options) {
      console.log(SOCIAL_PREVIEW_BACKFILL_USAGE);
      return;
    }
    if (!isMongoConfigured() || resolveMediaStorageProviderName() !== "r2") {
      throw new Error("Backfill requires the API environment with MONGODB_URI and MEDIA_STORAGE_PROVIDER=r2.");
    }
    resolveR2MediaStorageConfig();
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Invalid backfill configuration.");
    process.exitCode = 1;
    return;
  }

  try {
    await connectMongoClient();
    const initiatives = getMongoCollection<SocialPreviewBackfillRow>(MONGO_COLLECTIONS.initiatives);
    const report = await runSocialPreviewBackfill(options, {
      // Initiative persistence writes _id and initiativeId to the same value.
      // An exclusive _id range uses the built-in index and survives deletions.
      readBatch: (after, limit) => initiatives
        .find(after === null ? {} : { _id: { $gt: after } }, { maxTimeMS: 10_000 })
        .sort({ _id: 1 })
        .hint("_id_")
        .limit(limit)
        .toArray(),
      getOverrideByPageId: getSeoPageOverrideByPageId,
      prepare: prepareAndStoreSocialPreview,
    });
    console.log(JSON.stringify(report, null, 2));
    if (report.status === "failed") {
      console.error("Backfill stopped. Retry in the same mode with --after-initiative-id set to " +
        "resumeAfterInitiativeId (omit the flag when null).");
      process.exitCode = 1;
    }
  } catch {
    // Connection errors can contain private infrastructure details.
    console.error("Could not start the backfill. Verify the API environment and retry with the same cursor.");
    process.exitCode = 1;
  } finally {
    try {
      await disconnectMongoClient();
    } catch {
      console.error("Could not close the MongoDB connection cleanly.");
      process.exitCode = 1;
    }
  }
}

void main();
