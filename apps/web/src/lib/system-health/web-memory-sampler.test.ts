/**
 * HU-MEM-08 — process-lifetime Web memory samples.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { isPublicSeoLocalizedVariantEligible } from "../seo/public-seo-localized-eligibility";
import {
  collectPublicSitemapPathEntries,
} from "../seo/sitemap/build-public-sitemap";
import { dedupeSitemapPathEntries } from "../seo/sitemap/dedupe-sitemap-entries";
import { listCountrySitemapEntries } from "../seo/sitemap/providers/countries";
import { listStaticPublicSitemapEntries } from "../seo/sitemap/providers/static-public-pages";
import { buildPublicSeoLocalizedVariantPredicate } from "../seo/public-seo-localized-eligibility-loader";
import {
  openSitemapBuildObservation,
  closeSitemapBuildObservation,
  resetSitemapBuildOverlapForTests,
} from "./sitemap-build-diagnostic";
import { readWebWorkloadGauges } from "./web-memory-gauges";
import type { V8MemorySample } from "./web-process-memory";
import {
  WEB_MEMORY_RSS_STEP_BYTES,
  WEB_MEMORY_SAMPLE_INTERVAL_MS,
  buildWebMemorySampleRecord,
  considerWebMemoryRssStep,
  emitWebMemoryIntervalSample,
  memorySampleFieldNames,
  recordSitemapMemoryBoundary,
  resetWebMemorySamplerForTests,
  shouldStartWebMemorySampler,
  startWebMemorySampler,
  stopWebMemorySamplerForTests,
  webMemorySamplerStartedForTests,
  withSeoEligibilityOperation,
  withSeoMetadataOperation,
  writeMemorySampleStdout,
  type WebMemorySamplerTimer,
} from "./web-memory-sampler";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function memory(rss: number, arrayBuffers = 44): NodeJS.MemoryUsage {
  return { rss, heapUsed: 11, heapTotal: 22, external: 33, arrayBuffers };
}

function install(input: {
  readonly lines: string[];
  readonly rss: () => number;
  readonly nowMs?: () => number;
  readonly writeLine?: (line: string) => void;
  readonly readCgroupFile?: (path: string) => string | null;
  readonly readProcStatusFile?: (path: string) => string | null;
  readonly readV8Memory?: () => V8MemorySample;
  readonly arrayBuffers?: number;
}): void {
  resetWebMemorySamplerForTests();
  startWebMemorySampler({
    setIntervalFn: () => ({ unref() {} }),
    clearIntervalFn: () => undefined,
    nowMs: input.nowMs ?? (() => 0),
    readMemory: () => memory(input.rss(), input.arrayBuffers ?? 44),
    readEnv: () =>
      ({
        WEB_PROCESS_MEMORY_LIMIT_BYTES: String(512 * 1024 * 1024),
        RENDER_INSTANCE_ID: "4ng7s",
      }) as unknown as NodeJS.ProcessEnv,
    readUptimeSeconds: () => 90,
    readPid: () => 4242,
    writeLine: input.writeLine ?? ((line) => input.lines.push(line)),
    readCgroupFile: input.readCgroupFile ?? (() => null),
    ...(input.readProcStatusFile ? { readProcStatusFile: input.readProcStatusFile } : {}),
    ...(input.readV8Memory ? { readV8Memory: input.readV8Memory } : {}),
  });
  stopWebMemorySamplerForTests();
}

describe("HU-MEM-08 web memory sampler", () => {
  it("starts one unref'd 30-second timer per process", () => {
    resetWebMemorySamplerForTests();
    const timers: Array<
      WebMemorySamplerTimer & { unrefed: boolean; delayMs: number; callback: () => void }
    > = [];
    const lines: string[] = [];
    const setIntervalFn = (callback: () => void, delayMs: number) => {
      const timer = {
        unrefed: false,
        delayMs,
        callback,
        unref() {
          this.unrefed = true;
        },
      };
      timers.push(timer);
      return timer;
    };
    try {
      startWebMemorySampler({
        setIntervalFn,
        clearIntervalFn: () => undefined,
        nowMs: () => Date.parse("2026-10-18T18:34:22.000Z"),
        readMemory: () => memory(200 * 1024 * 1024),
        readEnv: () => ({ RENDER_INSTANCE_ID: "4ng7s" }) as unknown as NodeJS.ProcessEnv,
        readUptimeSeconds: () => 293,
        readPid: () => 7,
        writeLine: (line) => lines.push(line),
      });
      startWebMemorySampler({
        setIntervalFn,
        writeLine: (line) => lines.push(line),
      });
      assert.equal(timers.length, 1);
      assert.equal(timers[0]?.delayMs, WEB_MEMORY_SAMPLE_INTERVAL_MS);
      assert.equal(timers[0]?.unrefed, true);
      assert.equal(webMemorySamplerStartedForTests(), true);
      assert.equal(lines.length, 1);
      timers[0]?.callback();
      assert.equal(lines.length, 2);
      assert.equal(JSON.parse(lines[0] ?? "{}").reason, "interval");
      assert.equal(JSON.parse(lines[1] ?? "{}").reason, "interval");
    } finally {
      resetWebMemorySamplerForTests();
    }
  });

  it("activates only for the Node.js runtime", () => {
    assert.equal(shouldStartWebMemorySampler("nodejs"), true);
    assert.equal(shouldStartWebMemorySampler("edge"), false);
    assert.equal(shouldStartWebMemorySampler(undefined), false);
    const source = readFileSync(path.join(webRoot, "src/instrumentation.ts"), "utf8");
    assert.match(source, /NEXT_RUNTIME !== "nodejs"/);
    assert.doesNotMatch(source, /onRequestError/);
    const sampler = readFileSync(
      path.join(webRoot, "src/lib/system-health/web-memory-sampler.ts"),
      "utf8",
    );
    assert.doesNotMatch(sampler, /mongodb|system-health\/events|fetch\(/);
  });

  it("counts overlapping SEO work and clears the counters after rejection", async () => {
    resetWebMemorySamplerForTests();
    const lines: string[] = [];
    let rss = 0;
    install({ lines, rss: () => rss, nowMs: () => 0 });
    let releaseFirst: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const first = withSeoEligibilityOperation(async () => {
      await gate;
      return "first";
    });
    await Promise.resolve();
    assert.equal(readWebWorkloadGauges().activeSeoEligibilityOperations, 1);

    let seenDuringSecond = 0;
    const second = withSeoEligibilityOperation(async () => {
      seenDuringSecond = readWebWorkloadGauges().activeSeoEligibilityOperations;
      return "second";
    });
    assert.equal(await second, "second");
    assert.equal(seenDuringSecond, 2);
    assert.equal(readWebWorkloadGauges().activeSeoEligibilityOperations, 1);

    releaseFirst();
    assert.equal(await first, "first");
    assert.equal(readWebWorkloadGauges().activeSeoEligibilityOperations, 0);

    await assert.rejects(
      () =>
        withSeoMetadataOperation(async () => {
          await withSeoEligibilityOperation(async () => {
            throw new Error("eligibility failed");
          });
        }),
      /eligibility failed/,
    );
    assert.deepEqual(readWebWorkloadGauges(), {
      activeSitemapBuilds: 0,
      activeSeoMetadataOperations: 0,
      activeSeoEligibilityOperations: 0,
      waitingSeoMetadataEligibilityOperations: 0,
      activeSeoMetadataEligibilityPermits: 0,
      peakWaitingSeoMetadataEligibilityOperations: 0,
      activeSeoEvidenceFetches: 0,
      waitingSeoEvidenceFetches: 0,
      activeSeoMetadataDedupeKeys: 0,
      activeSeoMetadataDedupeFollowers: 0,
      seoMetadataDedupeHits: 0,
      seoMetadataDedupeBypasses: 0,
      peakSeoMetadataDedupeKeys: 0,
      peakSeoMetadataDedupeFollowers: 0,
      sitemapSingleFlightBuilds: 0,
      sitemapSingleFlightJoins: 0,
      sitemapSingleFlightInFlight: 0,
    });
    resetWebMemorySamplerForTests();
  });

  it("limits RSS step records to 32 MiB, 10 seconds, and six per minute", () => {
    const lines: string[] = [];
    let rss = 0;
    let now = 0;
    install({ lines, rss: () => rss, nowMs: () => now });
    lines.length = 0;
    emitWebMemoryIntervalSample(0);
    assert.equal(JSON.parse(lines.at(-1) ?? "{}").reason, "interval");

    rss = WEB_MEMORY_RSS_STEP_BYTES - 1;
    considerWebMemoryRssStep(0);
    assert.equal(lines.length, 1);

    now = 0;
    rss = WEB_MEMORY_RSS_STEP_BYTES;
    considerWebMemoryRssStep(0);
    assert.equal(lines.filter((line) => JSON.parse(line).reason === "rss_step").length, 1);

    now = 5_000;
    rss = WEB_MEMORY_RSS_STEP_BYTES * 2;
    considerWebMemoryRssStep(5_000);
    assert.equal(lines.filter((line) => JSON.parse(line).reason === "rss_step").length, 1);

    const laterSteps = [10_000, 20_000, 30_000, 40_000, 50_000];
    for (const [index, at] of laterSteps.entries()) {
      now = at;
      rss = WEB_MEMORY_RSS_STEP_BYTES * (index + 2);
      considerWebMemoryRssStep(at);
    }
    assert.equal(lines.filter((line) => JSON.parse(line).reason === "rss_step").length, 6);

    now = 60_000;
    rss = WEB_MEMORY_RSS_STEP_BYTES * 8;
    considerWebMemoryRssStep(60_000);
    assert.equal(lines.filter((line) => JSON.parse(line).reason === "rss_step").length, 6);

    now = 70_000;
    rss = WEB_MEMORY_RSS_STEP_BYTES * 9;
    considerWebMemoryRssStep(70_000);
    assert.equal(lines.filter((line) => JSON.parse(line).reason === "rss_step").length, 7);
    resetWebMemorySamplerForTests();
  });

  it("omits request data and keeps the sample field set closed", () => {
    const lines: string[] = [];
    install({
      lines,
      rss: () => 198 * 1024 * 1024,
      nowMs: () => Date.parse("2026-10-18T18:34:22.000Z"),
    });
    lines.length = 0;
    const record = buildWebMemorySampleRecord({ reason: "interval", nowMs: Date.parse("2026-10-18T18:34:22.000Z") });
    for (const key of Object.keys(record)) {
      assert.ok(memorySampleFieldNames().includes(key), key);
    }
    const serialized = JSON.stringify(record);
    assert.equal(serialized.includes("http"), false);
    assert.equal(serialized.includes("token"), false);
    assert.equal(serialized.includes("password"), false);
    assert.equal(serialized.includes("@"), false);
    assert.equal(serialized.includes("/blog"), false);
    assert.equal(record.kind, "web_system_health");
    assert.equal(record.operation, "memory_sample");
    assert.equal(record.instanceId, "4ng7s");
    assert.equal(record.pid, 4242);
    assert.equal(record.heapUsed, 11);
    assert.equal(record.heapTotal, 22);
    assert.equal(record.external, 33);
    assert.equal(record.arrayBuffers, 44);
    assert.equal(record.cgroupMemoryCurrentBytes, null);
    assert.equal(record.cgroupMemoryLimitBytes, null);
    assert.equal(record.waitingSeoMetadataEligibilityOperations, 0);
    assert.equal(record.activeSeoMetadataEligibilityPermits, 0);
    assert.equal(record.peakWaitingSeoMetadataEligibilityOperations, 0);
    assert.equal(record.activeSeoEvidenceFetches, 0);
    assert.equal(record.waitingSeoEvidenceFetches, 0);
    assert.equal(record.activeSeoMetadataDedupeKeys, 0);
    assert.equal(record.activeSeoMetadataDedupeFollowers, 0);
    assert.equal(record.seoMetadataDedupeHits, 0);
    assert.equal(record.seoMetadataDedupeBypasses, 0);
    assert.equal(record.peakSeoMetadataDedupeKeys, 0);
    assert.equal(record.peakSeoMetadataDedupeFollowers, 0);
    assert.equal(record.sitemapSingleFlightBuilds, 0);
    assert.equal(record.sitemapSingleFlightJoins, 0);
    assert.equal(record.sitemapSingleFlightInFlight, 0);
    assert.equal(record.uptimeSeconds, 90);
    assert.equal(record.pressure, "below");
    recordSitemapMemoryBoundary("start");
    const boundary = JSON.parse(lines.at(-1) ?? "{}") as { boundary?: string; reason?: string };
    assert.equal(boundary.reason, "sitemap_boundary");
    assert.equal(boundary.boundary, "start");
    resetWebMemorySamplerForTests();
  });

  it("HU-MEM-12C. samples cgroup bytes when readable and survives missing files", () => {
    const lines: string[] = [];
    const files = new Map<string, string>([
      ["/sys/fs/cgroup/memory.current", "314572800\n"],
      ["/sys/fs/cgroup/memory.max", "536870912\n"],
    ]);
    install({
      lines,
      rss: () => 198 * 1024 * 1024,
      nowMs: () => 1,
      readCgroupFile: (path) => files.get(path) ?? null,
    });
    lines.length = 0;
    const withCgroup = buildWebMemorySampleRecord({ reason: "interval", nowMs: 1 });
    assert.equal(withCgroup.cgroupMemoryCurrentBytes, 314572800);
    assert.equal(withCgroup.cgroupMemoryLimitBytes, 536870912);
    assert.equal(withCgroup.arrayBuffers, 44);

    install({
      lines,
      rss: () => 198 * 1024 * 1024,
      nowMs: () => 2,
      readCgroupFile: () => {
        throw new Error("ENOENT");
      },
    });
    assert.doesNotThrow(() => emitWebMemoryIntervalSample(2));
    const missing = JSON.parse(lines.at(-1) ?? "{}") as {
      cgroupMemoryCurrentBytes: number | null;
      cgroupMemoryLimitBytes: number | null;
    };
    assert.equal(missing.cgroupMemoryCurrentBytes, null);
    assert.equal(missing.cgroupMemoryLimitBytes, null);

    install({
      lines: [],
      rss: () => 1,
      nowMs: () => 3,
      readCgroupFile: (path) => (path.endsWith("memory.max") ? "max\n" : "100\n"),
    });
    const unlimited = buildWebMemorySampleRecord({ reason: "interval", nowMs: 3 });
    assert.equal(unlimited.cgroupMemoryCurrentBytes, 100);
    assert.equal(unlimited.cgroupMemoryLimitBytes, null);
    resetWebMemorySamplerForTests();
  });

  it("keeps sitemap paths and eligibility decisions unchanged", async () => {
    const lines: string[] = [];
    install({ lines, rss: () => 10, nowMs: () => 1_000 });
    resetSitemapBuildOverlapForTests();
    const entries = await collectPublicSitemapPathEntries({
      includeDynamicProviders: false,
      seoIndexableLocales: [],
    });
    assert.deepEqual(
      entries,
      dedupeSitemapPathEntries([
        ...listStaticPublicSitemapEntries(),
        ...listCountrySitemapEntries(),
      ]),
    );
    const boundaries = lines
      .map((line) => JSON.parse(line) as { reason?: string; boundary?: string; activeSitemapBuilds?: number })
      .filter((record) => record.reason === "sitemap_boundary");
    assert.deepEqual(
      boundaries.map((record) => [record.boundary, record.activeSitemapBuilds]),
      [
        ["start", 1],
        ["completion", 0],
      ],
    );
    assert.equal(lines.some((line) => line.includes("system-health/events")), false);

    const predicate = await buildPublicSeoLocalizedVariantPredicate({
      localeFreePaths: ["/blog/post", "/knowledge/article"],
      locales: [],
    });
    assert.equal(predicate("/blog/post", "uk"), false);
    assert.equal(predicate("/knowledge/article", "uk"), false);
    assert.equal(
      isPublicSeoLocalizedVariantEligible({
        localeFreePath: "/knowledge/article",
        evidence: {
          webUiPublished: true,
          brandPublishedForLocale: true,
          legalPrivacyPublished: true,
          legalTermsPublished: true,
          civicMediaCurrent: true,
          entityCurrent: true,
        },
      }),
      false,
    );
    assert.equal(readWebWorkloadGauges().activeSeoEligibilityOperations, 0);
    resetWebMemorySamplerForTests();
    resetSitemapBuildOverlapForTests();
  });

  it("does not fail the caller when stdout cannot be written", async () => {
    install({
      lines: [],
      rss: () => WEB_MEMORY_RSS_STEP_BYTES * 4,
      nowMs: () => 30_000,
      writeLine: () => {
        throw new Error("EPIPE stdout unavailable");
      },
    });
    assert.equal(await withSeoEligibilityOperation(async () => "ok"), "ok");
    assert.equal(readWebWorkloadGauges().activeSeoEligibilityOperations, 0);
    assert.doesNotThrow(() => emitWebMemoryIntervalSample());
    assert.doesNotThrow(() => recordSitemapMemoryBoundary("completion"));
    assert.doesNotThrow(() => writeMemorySampleStdout("{}\n"));
    resetWebMemorySamplerForTests();
  });

  it("samples one thousand interval records well under a millisecond each", () => {
    const lines: string[] = [];
    install({ lines, rss: () => 1024, nowMs: () => 1 });
    lines.length = 0;
    const started = performance.now();
    for (let index = 0; index < 1000; index += 1) {
      emitWebMemoryIntervalSample(index);
    }
    const elapsedMs = performance.now() - started;
    assert.equal(lines.length, 1000);
    assert.ok(elapsedMs < 1000, `1000 samples took ${elapsedMs}ms`);
    resetWebMemorySamplerForTests();
  });

  it("HU-MEM-14D.2 reads each diagnostic file once per emitted sample", () => {
    const lines: string[] = [];
    const paths: string[] = [];
    install({
      lines,
      rss: () => 1024,
      nowMs: () => 1,
      readCgroupFile: (path) => {
        paths.push(path);
        if (path.endsWith("memory.current")) return "147939328\n";
        if (path.endsWith("memory.max")) return "536870912\n";
        if (path.endsWith("memory.peak")) return "274825216\n";
        if (path.endsWith("memory.stat")) {
          return "anon 82538496\nfile 51679232\nkernel 12763136\nsock 0\ninactive_file 1\nactive_file 2\n";
        }
        if (path.endsWith("memory.events")) return "max 0\noom 0\noom_kill 0\n";
        return null;
      },
      readProcStatusFile: (path) => {
        paths.push(path);
        return "RssAnon:\t79332 kB\nRssFile:\t23676 kB\nRssShmem:\t0 kB\nThreads:\t11\n";
      },
      readV8Memory: () => ({
        totalPhysicalSizeBytes: 10,
        totalHeapSizeBytes: 20,
        usedHeapSizeBytes: 5,
        heapSizeLimitBytes: 30,
        mallocedMemoryBytes: 0,
        peakMallocedMemoryBytes: 7,
        externalMemoryBytes: 8,
        nativeContextCount: 1,
        detachedContextCount: 0,
        oldSpaceUsedBytes: 3,
        oldSpaceAllocatedBytes: 4,
        largeObjectSpaceUsedBytes: null,
        largeObjectSpaceAllocatedBytes: null,
        codeSpaceUsedBytes: 1,
        codeSpaceAllocatedBytes: 2,
      }),
    });
    paths.length = 0;
    considerWebMemoryRssStep(1);
    assert.equal(paths.length, 0);

    lines.length = 0;
    const record = buildWebMemorySampleRecord({ reason: "interval", nowMs: 1 });
    assert.deepEqual(paths, [
      "/sys/fs/cgroup/memory.stat",
      "/sys/fs/cgroup/memory.events",
      "/sys/fs/cgroup/memory.current",
      "/sys/fs/cgroup/memory.max",
      "/sys/fs/cgroup/memory.peak",
      "/proc/self/status",
    ]);
    assert.equal(record.cgroupMemoryAnonBytes, 82538496);
    assert.equal(record.cgroupMemoryFileBytes, 51679232);
    assert.equal(record.cgroupMemoryKernelBytes, 12763136);
    assert.equal(record.cgroupMemorySocketBytes, 0);
    assert.equal(record.cgroupMemoryPeakBytes, 274825216);
    assert.equal(record.cgroupMemoryOomEvents, 0);
    assert.equal(record.processRssAnonBytes, 79332 * 1024);
    assert.equal(record.processRssFileBytes, 23676 * 1024);
    assert.equal(record.processRssShmemBytes, 0);
    assert.equal(record.processThreadCount, 11);
    assert.equal(record.v8UsedHeapSizeBytes, 5);
    assert.equal(record.v8LargeObjectSpaceUsedBytes, null);
    assert.equal(record.activeSeoMetadataDedupeKeys, 0);
    assert.equal(WEB_MEMORY_SAMPLE_INTERVAL_MS, 30_000);
    for (const value of Object.values(record)) {
      assert.equal(value === null || typeof value === "number" || typeof value === "string", true);
    }
    resetWebMemorySamplerForTests();
  });

  it("HU-MEM-14D.2 keeps a sample when diagnostic readers fail", () => {
    const lines: string[] = [];
    install({
      lines,
      rss: () => 2048,
      nowMs: () => 9,
      readCgroupFile: () => {
        throw new Error("EACCES cgroup");
      },
      readProcStatusFile: () => {
        throw new Error("EACCES proc");
      },
      readV8Memory: () => {
        throw new Error("v8 unavailable");
      },
    });
    lines.length = 0;
    assert.doesNotThrow(() => emitWebMemoryIntervalSample(9));
    const record = JSON.parse(lines.at(-1) ?? "{}") as Record<string, unknown>;
    assert.equal(record.operation, "memory_sample");
    assert.equal(record.cgroupMemoryCurrentBytes, null);
    assert.equal(record.cgroupMemoryAnonBytes, null);
    assert.equal(record.processThreadCount, null);
    assert.equal(record.v8TotalHeapSizeBytes, null);
    assert.equal(record.activeSeoEvidenceFetches, 0);
    assert.equal(record.seoMetadataDedupeHits, 0);
    resetWebMemorySamplerForTests();
  });

  it("publishes the sitemap gauge for overlapping builds", () => {
    resetSitemapBuildOverlapForTests();
    openSitemapBuildObservation();
    openSitemapBuildObservation();
    assert.equal(readWebWorkloadGauges().activeSitemapBuilds, 2);
    closeSitemapBuildObservation();
    assert.equal(readWebWorkloadGauges().activeSitemapBuilds, 1);
    closeSitemapBuildObservation();
    assert.equal(readWebWorkloadGauges().activeSitemapBuilds, 0);
    resetSitemapBuildOverlapForTests();
  });
});
