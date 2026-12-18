import { buildSeoPageOverrideId, type Initiative, type SeoPageOverride } from "@hu/types";

import { isInitiativeEligibleForPublicProjection } from "../initiatives/initiative-public-projection.access.js";
import { resolveInitiativeSocialPreviewSource } from "./social-preview-source.js";
import {
  isRetryableSocialPreviewFailure,
  SocialPreviewPreparationError,
  type SocialPreviewPreparationResult,
} from "./social-preview.service.js";

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 1_000;
const DEFAULT_BATCH_SIZE = 25;
const MAX_BATCH_SIZE = 100;

export interface SocialPreviewBackfillOptions {
  apply: boolean;
  limit: number;
  batchSize: number;
  afterInitiativeId: string | null;
}

export const SOCIAL_PREVIEW_BACKFILL_USAGE =
  `backfill:initiative-social-previews [--dry-run | --apply] ` +
  `[--limit 1..${MAX_LIMIT}] [--batch-size 1..${MAX_BATCH_SIZE}] [--after-initiative-id ID]\n` +
  `Defaults: dry-run, --limit ${DEFAULT_LIMIT}, --batch-size ${DEFAULT_BATCH_SIZE}. ` +
  `The resume cursor is exclusive.`;

function boundedInteger(value: string | undefined, flag: string, maximum: number): number {
  const parsed = Number(value);
  if (!value || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(parsed) || parsed > maximum) {
    throw new Error(`${flag} must be an integer from 1 to ${maximum}.`);
  }
  return parsed;
}

export function parseSocialPreviewBackfillArgs(
  args: readonly string[],
): SocialPreviewBackfillOptions | null {
  const flags = args[0] === "--" ? args.slice(1) : args;
  if (flags.length === 1 && flags[0] === "--help") return null;

  const options: SocialPreviewBackfillOptions = {
    apply: false,
    limit: DEFAULT_LIMIT,
    batchSize: DEFAULT_BATCH_SIZE,
    afterInitiativeId: null,
  };
  const seen = new Set<string>();
  const entries = flags[Symbol.iterator]();
  for (const flag of entries) {
    if (seen.has(flag)) throw new Error("Backfill options must not be repeated.");
    seen.add(flag);
    switch (flag) {
      case "--dry-run":
      case "--apply":
        options.apply = flag === "--apply";
        break;
      case "--limit":
        options.limit = boundedInteger(entries.next().value, flag, MAX_LIMIT);
        break;
      case "--batch-size":
        options.batchSize = boundedInteger(entries.next().value, flag, MAX_BATCH_SIZE);
        break;
      case "--after-initiative-id": {
        const id = entries.next().value;
        if (!id || id.startsWith("--") || id.trim() !== id) {
          throw new Error("--after-initiative-id must be a non-empty initiative ID.");
        }
        options.afterInitiativeId = id;
        break;
      }
      default:
        throw new Error(`Unknown backfill option. ${SOCIAL_PREVIEW_BACKFILL_USAGE}`);
    }
  }
  if (seen.has("--dry-run") && seen.has("--apply")) {
    throw new Error("Choose either --dry-run or --apply.");
  }
  return options;
}

export type SocialPreviewBackfillRow = Initiative & { _id: string };

interface SocialPreviewBackfillDependencies {
  readBatch(after: string | null, limit: number): Promise<SocialPreviewBackfillRow[]>;
  getOverrideByPageId(pageId: string): Promise<SeoPageOverride | null>;
  prepare(source: string, options: { apply: boolean }): Promise<SocialPreviewPreparationResult>;
}

interface BackfillFailure {
  stage: "read-batch" | "initiative" | "read-override" | "prepare-cover" | "prepare-override";
  initiativeId: string | null;
  reason?: string;
}

interface SocialPreviewBackfillReport {
  mode: "dry-run" | "apply";
  status: "complete" | "limit" | "failed";
  startAfterInitiativeId: string | null;
  resumeAfterInitiativeId: string | null;
  counts: {
    scanned: number;
    skipped: number;
    eligible: number;
    reuse: number;
    derivative: number;
    fallback: number;
  };
  additionalR2Bytes: number;
  additionalR2Objects: number;
  failure?: BackfillFailure;
}

function readOverrideSource(override: SeoPageOverride | null): string | undefined {
  // The Admin repository holds fields validated on write. Ignore malformed
  // legacy values; the shared preparation service enforces managed media.
  const raw = override?.fields.socialImageUrl;
  const source = typeof raw === "string" ? raw.trim() : "";
  if (!source || source.length > 2_000) return undefined;
  if (source.startsWith("/") && !source.startsWith("//")) return source;
  return /^https?:\/\//i.test(source) && URL.canParse(source) ? source : undefined;
}

export async function runSocialPreviewBackfill(
  options: SocialPreviewBackfillOptions,
  dependencies: SocialPreviewBackfillDependencies,
): Promise<SocialPreviewBackfillReport> {
  const { apply, limit, batchSize, afterInitiativeId } = options;
  boundedInteger(String(limit), "--limit", MAX_LIMIT);
  boundedInteger(String(batchSize), "--batch-size", MAX_BATCH_SIZE);
  const counts = { scanned: 0, skipped: 0, eligible: 0, reuse: 0, derivative: 0, fallback: 0 };
  const preparedSources = new Map<string, SocialPreviewPreparationResult>();
  const countedDerivatives = new Set<string>();
  let after = afterInitiativeId;
  let additionalR2Bytes = 0;

  const report = (
    status: SocialPreviewBackfillReport["status"],
    failure?: BackfillFailure,
  ): SocialPreviewBackfillReport => ({
    mode: apply ? "apply" : "dry-run",
    status,
    startAfterInitiativeId: afterInitiativeId,
    resumeAfterInitiativeId: status === "complete" ? null : after,
    counts,
    additionalR2Bytes,
    additionalR2Objects: countedDerivatives.size,
    ...(failure ? { failure } : {}),
  });

  async function prepare(source: string | undefined) {
    if (!source) return undefined;
    const previous = preparedSources.get(source);
    if (previous) return previous;
    const result = await dependencies.prepare(source, { apply });
    if (
      apply && result.kind === "fallback" && result.reason &&
      isRetryableSocialPreviewFailure(result.reason)
    ) {
      throw new SocialPreviewPreparationError(result.reason);
    }
    preparedSources.set(source, result);
    if (result.kind === "derivative" && result.additionalBytes > 0) {
      const key = result.storageKey ? `object:${result.storageKey}` : `source:${source}`;
      if (!countedDerivatives.has(key)) {
        countedDerivatives.add(key);
        additionalR2Bytes += result.additionalBytes;
      }
    }
    return result;
  }

  for (;;) {
    // At most one extra record is read to distinguish a limit stop from EOF.
    const size = Math.min(batchSize, limit - counts.scanned + 1);
    let rows: SocialPreviewBackfillRow[];
    try {
      rows = await dependencies.readBatch(after, size);
    } catch {
      return report("failed", { stage: "read-batch", initiativeId: null });
    }
    for (const initiative of rows) {
      if (counts.scanned === limit) return report("limit");
      const id = initiative._id;
      let stage: BackfillFailure["stage"] = "initiative";
      try {
        if (!id || id !== initiative.initiativeId) {
          throw new Error("Expected an initiative document keyed by its initiative ID.");
        }
        if (isInitiativeEligibleForPublicProjection(initiative)) {
          stage = "read-override";
          const override = readOverrideSource(
            await dependencies.getOverrideByPageId(buildSeoPageOverrideId("initiative", id)),
          );
          // Warm both assets, but classify the effective preview only once:
          // an unusable override falls through to the prepared cover.
          stage = "prepare-cover";
          const cover = await prepare(resolveInitiativeSocialPreviewSource(initiative.metadata));
          stage = "prepare-override";
          const custom = await prepare(override);
          const effective = custom && custom.kind !== "fallback" ? custom : cover;
          counts[effective?.kind ?? "fallback"]++;
          counts.eligible++;
        } else {
          counts.skipped++;
        }
        counts.scanned++;
        after = id;
      } catch (error) {
        // Keep the cursor behind the failed row. Do not log dependency errors:
        // they may contain an upstream URL, storage endpoint, or connection data.
        const reason = error instanceof SocialPreviewPreparationError &&
          isRetryableSocialPreviewFailure(error.reason) ? error.reason : undefined;
        return report("failed", {
          stage,
          initiativeId: typeof id === "string" ? id : null,
          ...(reason ? { reason } : {}),
        });
      }
    }
    if (rows.length < size) return report("complete");
  }
}
