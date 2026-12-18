# Initiative social preview rollout

The public Initiative and Public Choice election pages use the same WEB metadata builder. The API provides an optional verified image descriptor for the current cover and, separately, for a verified Initiative Admin SEO image override. The metadata uses the normal anonymous initiative projection and cached localization. No page request retrieves or processes image bytes.

On publication, republication, approved cover replacement, or Initiative SEO image override replacement, the API schedules work in the existing outbox. The worker checks current public eligibility in MongoDB. Managed public initiative JPEG/PNG assets that already meet the preview constraints can be reused; other usable JPEG, PNG, and WebP assets are encoded once to a 1200 × 630 JPEG with contained, undistorted artwork. Only images under the configured public media origin's `initiatives/` namespace are processed. Video provider page URLs and unverified external overrides are never used as previews; a managed approved thumbnail or current cover can be used, otherwise WEB uses its bundled branded PNG. When changing the branded artwork, use a new fallback URL.

New JPEGs use content-addressed R2 keys under `initiatives/social-previews/v1/`; conditional creation prevents duplicate objects and preserves existing versions. Preparation checks anonymous public delivery before saving a derivative descriptor. MongoDB stores small descriptors in `initiative_social_previews` under its default unique `_id` index, keyed to immutable source URLs. The original source asset and initiative record are not rewritten. A new source never inherits the previous descriptor. Successfully prepared derivatives survive process restarts; transient failures use the outbox retry budget, with source fingerprints rather than source URLs in diagnostics. A missing descriptor never blocks publishing or WEB rendering. Previously disclosed public image URLs and copies in third-party caches cannot be recalled by changing metadata.

## Deployment

1. Deploy API first. Confirm the new process is live, the old outbox worker has drained, and existing MongoDB, R2, and outbox dispatch settings are intact. No new environment variables, indexes, or localization publication are needed. The API identity must be able to write to the new descriptor collection, and the existing R2 identity must be able to check and conditionally write objects under the preview prefix.
2. Deploy WEB. It tolerates missing descriptors and uses the branded fallback until preparation completes. Keeping the API first also makes election metadata available with WEB's first release.
3. Run the existing-initiative backfill only with separate owner approval. After apply, verify a current cover, a replaced cover, a localized initiative, and an election URL using raw crawler HTML and the exact advertised image URL. Social platforms may still require a rescrape or retain their own caches.

## Bounded backfill

In the deployed API Render Shell, run from `apps/api` (the service directory containing `dist/`) and inherit the existing service environment. No credentials belong in the command. The dry run is the default and does not write MongoDB or R2. It reads a bounded page in `_id` order, checks current public eligibility, decodes candidate assets to estimate exact encoded bytes, and checks R2 for existing derivatives.

```sh
node dist/scripts/backfill-initiative-social-previews.js --dry-run --limit 100 --batch-size 25
```

The report includes scanned and eligible counts, current compatible images (`reuse`), effective derivative and fallback counts, and additional R2 objects and bytes. Estimate and apply results can change if assets or eligibility change between runs. `limit` bounds records scanned, including skipped records, with one extra cursor read to detect the end. On `status: "limit"` or `"failed"`, continue in the same mode with `--after-initiative-id` set to `resumeAfterInitiativeId` (omit when null). A failed row is not advanced past. A fresh complete pass can find newly eligible records before a previous cursor.

Only after explicit approval to write, start apply from the beginning with `--apply` in place of `--dry-run`; continue apply with its own resume cursors. Reprocessing an existing descriptor or derivative does not create another object. Run one backfill process at a time to keep API CPU and R2 traffic bounded.
