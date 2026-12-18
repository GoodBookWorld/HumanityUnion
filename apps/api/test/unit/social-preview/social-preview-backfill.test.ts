import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { SeoPageOverride } from "@hu/types";

import {
  parseSocialPreviewBackfillArgs,
  runSocialPreviewBackfill,
  type SocialPreviewBackfillRow,
} from "../../../src/modules/social-preview/social-preview-backfill.js";
import {
  SocialPreviewPreparationError,
  type SocialPreviewPreparationResult,
} from "../../../src/modules/social-preview/social-preview.service.js";

function row(
  id: string,
  options: Partial<SocialPreviewBackfillRow> = {},
): SocialPreviewBackfillRow {
  return {
    _id: id,
    initiativeId: id,
    lifecyclePhase: "projected",
    status: "discussion",
    visibility: { policy: "public" },
    stewardId: "steward",
    title: "Test initiative",
    description: "Test description",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    revisions: [],
    contributions: [],
    timeline: [],
    ...options,
    metadata: {
      category: "test",
      tags: [],
      region: "test",
      language: "en",
      communitySlug: "test",
      activityArea: "test",
      imageUrl: media(id),
      ...options.metadata,
    },
  };
}

function media(id: string): string {
  return `https://media.example/initiatives/${id}.jpg`;
}

function override(id: string, socialImageUrl: string): SeoPageOverride {
  return {
    pageId: `initiative:${id}`,
    family: "initiative",
    entityKey: id,
    canonicalPath: `/initiatives/public/${id}`,
    fields: { socialImageUrl },
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    updatedByParticipantId: "admin",
  };
}

function readRows(rows: SocialPreviewBackfillRow[], calls: [string | null, number][] = []) {
  return async (after: string | null, limit: number) => {
    calls.push([after, limit]);
    return [...rows]
      .sort((left, right) => left._id < right._id ? -1 : 1)
      .filter(({ _id }) => after === null || _id > after)
      .slice(0, limit);
  };
}

function options(...args: string[]) {
  return parseSocialPreviewBackfillArgs(args)!;
}

const REUSE: SocialPreviewPreparationResult = { kind: "reuse", additionalBytes: 0 };
const FALLBACK: SocialPreviewPreparationResult = {
  kind: "fallback",
  additionalBytes: 0,
  reason: "unsupported-image",
};
const DERIVATIVE: SocialPreviewPreparationResult = {
  kind: "derivative",
  additionalBytes: 500,
  storageKey: "initiatives/social-previews/v1/same-output.jpg",
};

describe("initiative social preview backfill", () => {
  it("uses a bounded dry run by default and rejects ambiguous or invalid options", () => {
    assert.deepEqual(options(), { apply: false, limit: 100, batchSize: 25, afterInitiativeId: null });
    assert.equal(options("--", "--apply").apply, true);
    assert.equal(parseSocialPreviewBackfillArgs(["--help"]), null);
    for (const flags of [
      ["--apply", "--dry-run"], ["--dry-run", "--dry-run"], ["--limit", "0"],
      ["--limit", "1001"], ["--batch-size", "101"], ["--batch-size", "1.5"],
      ["--after-initiative-id"], ["--after-initiative-id", "--apply"], ["--unknown"],
    ]) {
      assert.throws(() => options(...flags));
    }
  });

  it("uses a stable exclusive cursor and never processes a lookahead row", async () => {
    const calls: [string | null, number][] = [];
    const prepared: string[] = [];
    const dependencies = {
      readBatch: readRows([row("c"), row("a"), row("b")], calls),
      getOverrideByPageId: async () => null,
      prepare: async (source: string, { apply }: { apply: boolean }) => {
        assert.equal(apply, false);
        prepared.push(source);
        return REUSE;
      },
    };
    const first = await runSocialPreviewBackfill(options("--limit", "2", "--batch-size", "2"), dependencies);
    assert.equal(first.status, "limit");
    assert.equal(first.resumeAfterInitiativeId, "b");
    assert.deepEqual(calls, [[null, 2], ["b", 1]]);
    assert.deepEqual(prepared, [media("a"), media("b")]);

    // The cursor remains valid even when its own row no longer exists.
    const second = await runSocialPreviewBackfill(options("--after-initiative-id", "b", "--limit", "1"), {
      ...dependencies,
      readBatch: readRows([row("c"), row("a")]),
    });
    assert.equal(second.status, "complete");
    assert.equal(second.resumeAfterInitiativeId, null);
    assert.deepEqual(prepared, [media("a"), media("b"), media("c")]);
  });

  it("warms eligible covers and stored Admin overrides without double-counting effective previews or bytes", async () => {
    const approvedVideo = row("b");
    approvedVideo.metadata.coverMedia = {
      url: "https://www.youtube.com/watch?v=abcdefghijk",
      verificationStatus: "approved",
      type: "video_external",
      thumbnailUrl: media("thumbnail"),
    };
    const pending = row("f");
    pending.metadata.coverMedia = {
      url: media("f"),
      verificationStatus: "pending",
      type: "image",
    };
    const approvedImage = row("g");
    approvedImage.metadata.coverMedia = {
      url: media("new-cover"),
      verificationStatus: "approved",
      type: "image",
    };
    const sameSource = row("h");
    sameSource.metadata.imageUrl = media("a");
    const uncovered = row("i");
    const invalidOverride = row("j");
    const rows = [
      row("a"), approvedVideo, row("c", { administrativelyBlocked: true }),
      row("d", { visibility: { policy: "steward_only" } }),
      row("e", { lifecyclePhase: "draft" }), pending, approvedImage, sameSource, uncovered,
      invalidOverride,
    ];
    const overrides = new Map([
      ["initiative:a", override("a", media("admin"))],
      ["initiative:b", override("b", media("bad-override"))],
      ["initiative:c", override("c", media("blocked-admin"))],
      ["initiative:d", override("d", media("private-admin"))],
      ["initiative:h", override("h", media("a"))],
      ["initiative:j", override("j", "javascript:alert(1)")],
    ]);
    const overrideReads: string[] = [];
    const prepared: string[] = [];
    const report = await runSocialPreviewBackfill(options("--batch-size", "2"), {
      readBatch: readRows(rows),
      getOverrideByPageId: async (id) => {
        overrideReads.push(id);
        return overrides.get(id) ?? null;
      },
      prepare: async (source, { apply }) => {
        assert.equal(apply, false);
        prepared.push(source);
        if (source === media("admin") || source === media("thumbnail")) return DERIVATIVE;
        if (source === media("bad-override") || source === media("i")) return FALLBACK;
        return REUSE;
      },
    });
    assert.equal(report.mode, "dry-run");
    assert.equal(report.status, "complete");
    assert.deepEqual(report.counts, { scanned: 10, skipped: 3, eligible: 7, reuse: 3, derivative: 2, fallback: 2 });
    assert.equal(report.additionalR2Bytes, 500);
    assert.equal(report.additionalR2Objects, 1);
    assert.deepEqual(overrideReads, ["a", "b", "f", "g", "h", "i", "j"].map((id) => `initiative:${id}`));
    assert.deepEqual(prepared, ["a", "admin", "thumbnail", "bad-override", "new-cover", "i", "j"].map(media));
  });

  it("deduplicates derivative bytes by source if the preparation has no storage key", async () => {
    const second = row("b");
    second.metadata.imageUrl = media("a");
    let prepared = 0;
    const report = await runSocialPreviewBackfill(options(), {
      readBatch: readRows([row("a"), second]),
      getOverrideByPageId: async () => null,
      prepare: async () => {
        prepared++;
        return { kind: "derivative", additionalBytes: 333 };
      },
    });
    assert.equal(prepared, 1);
    assert.equal(report.counts.derivative, 2);
    assert.equal(report.additionalR2Bytes, 333);
    assert.equal(report.additionalR2Objects, 1);
  });

  it("stops apply before a transient failure and retries the partial row without another write", async () => {
    const stored = new Set<string>();
    let fail = true;
    const dependencies = {
      readBatch: readRows([row("a"), row("b"), row("c")]),
      getOverrideByPageId: async (id: string) => id === "initiative:b" ? override("b", media("admin")) : null,
      prepare: async (source: string, { apply }: { apply: boolean }) => {
        assert.equal(apply, true);
        if (source === media("admin") && fail) {
          return { ...FALLBACK, reason: "storage-unavailable" };
        }
        if (stored.has(source)) return REUSE;
        stored.add(source);
        return { ...DERIVATIVE, storageKey: source };
      },
    };
    const first = await runSocialPreviewBackfill(options("--apply"), dependencies);
    assert.equal(first.status, "failed");
    assert.equal(first.resumeAfterInitiativeId, "a");
    assert.deepEqual(first.failure, {
      stage: "prepare-override", initiativeId: "b", reason: "storage-unavailable",
    });
    assert.equal(first.counts.scanned, 1);
    assert.deepEqual([...stored], [media("a"), media("b")]);
    assert.equal(first.additionalR2Bytes, 1_000);

    fail = false;
    const retry = await runSocialPreviewBackfill(options("--apply", "--after-initiative-id", "a"), dependencies);
    assert.equal(retry.status, "complete");
    assert.equal(retry.counts.scanned, 2);
    assert.deepEqual([...stored], [media("a"), media("b"), media("admin"), media("c")]);
    assert.equal(retry.additionalR2Bytes, 1_000);
  });

  it("returns the last settled cursor and redacts errors from persistence", async () => {
    const getOverrideByPageId = async () => {
      throw new Error("mongodb://private-credentials");
    };
    const originalCursor = options("--apply", "--after-initiative-id", "a");
    const report = await runSocialPreviewBackfill(originalCursor, {
      readBatch: readRows([row("b")]),
      getOverrideByPageId,
      prepare: async () => assert.fail("Should not prepare after override lookup fails"),
    });
    assert.equal(report.status, "failed");
    assert.equal(report.resumeAfterInitiativeId, "a");
    assert.deepEqual(report.failure, { stage: "read-override", initiativeId: "b" });
    assert.doesNotMatch(JSON.stringify(report), /private-credentials/);

    const readFailure = await runSocialPreviewBackfill(originalCursor, {
      readBatch: async () => { throw new Error("private Mongo error"); },
      getOverrideByPageId,
      prepare: async () => assert.fail("Should not prepare after batch read fails"),
    });
    assert.equal(readFailure.resumeAfterInitiativeId, "a");
    assert.deepEqual(readFailure.failure, { stage: "read-batch", initiativeId: null });
  });

  it("counts a missing source as fallback but stops apply on a failed source request", async () => {
    const report = await runSocialPreviewBackfill(options("--apply"), {
      readBatch: readRows([row("a"), row("b")]),
      getOverrideByPageId: async () => null,
      prepare: async (source) => {
        if (source === media("a")) return { ...FALLBACK, reason: "source-unavailable" };
        throw new SocialPreviewPreparationError("source-request-failed");
      },
    });
    assert.equal(report.status, "failed");
    assert.equal(report.counts.fallback, 1);
    assert.equal(report.resumeAfterInitiativeId, "a");
    assert.deepEqual(report.failure, {
      stage: "prepare-cover", initiativeId: "b", reason: "source-request-failed",
    });
  });
});
