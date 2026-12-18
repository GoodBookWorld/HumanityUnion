import type { PublicSocialImage } from "@hu/types";

import { logger } from "../../shared/observability/logger.js";
import { readPreparedSocialPreview, savePreparedSocialPreview } from "./social-preview.repository.js";
import { socialPreviewSourceKey } from "./social-preview-source.js";

export interface SocialPreviewPreparationResult {
  kind: "reuse" | "derivative" | "fallback";
  additionalBytes: number;
  image?: PublicSocialImage;
  reason?: string;
  storageKey?: string;
}

// These outcomes do not establish that an image is unusable.
const RETRYABLE_FAILURES = new Set([
  "unconfigured-media", "source-request-failed", "deadline-exceeded", "processor-unavailable",
  "storage-unavailable", "public-derivative-unavailable",
]);

export function isRetryableSocialPreviewFailure(reason: string): boolean {
  return RETRYABLE_FAILURES.has(reason);
}

/**
 * Public metadata reads: one indexed lookup for the current source, never an
 * image request, decode, or write. A repository failure degrades to fallback.
 */
export async function getPreparedSocialPreview(source?: string): Promise<PublicSocialImage | undefined> {
  if (!source) return undefined;
  try {
    return (await readPreparedSocialPreview(source))?.image;
  } catch {
    logger.warn("initiative_social_preview.lookup_failed", { sourceKey: socialPreviewSourceKey(source) });
    return undefined;
  }
}

/** Used only by the durable mutation consumer and the explicitly invoked backfill. */
export async function prepareAndStoreSocialPreview(
  source: string,
  options: { apply: boolean },
): Promise<SocialPreviewPreparationResult> {
  const existing = await readPreparedSocialPreview(source);
  if (existing) return { kind: existing.kind, image: existing.image, additionalBytes: 0 };

  const { prepareSocialPreviewImage } = await import("./prepare-social-preview-image.js");
  const result = await prepareSocialPreviewImage(source, options);
  if (result.kind === "fallback") {
    if (isRetryableSocialPreviewFailure(result.reason)) {
      throw new SocialPreviewPreparationError(result.reason);
    }
    return { kind: "fallback", additionalBytes: 0, reason: result.reason };
  }
  if (options.apply && result.image) {
    await savePreparedSocialPreview(source, { image: result.image, kind: result.kind });
  }
  return {
    kind: result.kind,
    image: result.image ?? undefined,
    additionalBytes: result.additionalStorageBytes,
    ...(result.kind === "derivative" ? { storageKey: result.storageKey } : {}),
  };
}

/** Stable category only, safe to retain in retry diagnostics. */
export class SocialPreviewPreparationError extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}
