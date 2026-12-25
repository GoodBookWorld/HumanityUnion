/**
 * Process-lifetime Web memory samples for Render Logs.
 * One unref'd timer. Samples are stdout JSON only — never Mongo, never request data.
 */

import { writeSync } from "node:fs";

import { takeWebAllocationDiagnosticSample } from "./web-request-allocation-diagnostic";
import {
  defaultCgroupMemoryFileReader,
  readCgroupMemoryBytes,
  type CgroupMemoryFileReader,
} from "./web-cgroup-memory";
import { resetSeoEvidenceFetchGateForTests } from "../seo/seo-evidence-fetch-gate";
import { resetSeoMetadataEligibilityGateForTests } from "../seo/seo-metadata-eligibility-gate";
import { resetSeoMetadataInflightDedupeForTests } from "../seo/seo-metadata-inflight-dedupe";
import {
  readWebWorkloadGauges,
  enterSeoEligibilityOperation,
  enterSeoMetadataOperation,
  leaveSeoEligibilityOperation,
  leaveSeoMetadataOperation,
  resetSeoOperationGaugesForTests,
} from "./web-memory-gauges";
import {
  defaultProcStatusFileReader,
  readProcStatusMemory,
  readV8MemorySample,
  readWebProcessMemorySnapshot,
  type ProcStatusFileReader,
  type ProcStatusMemory,
  type V8MemorySample,
} from "./web-process-memory";

export const WEB_MEMORY_SAMPLE_INTERVAL_MS = 30_000;
export const WEB_MEMORY_RSS_STEP_BYTES = 32 * 1024 * 1024;
export const WEB_MEMORY_RSS_STEP_MIN_GAP_MS = 10_000;
export const WEB_MEMORY_RSS_STEP_MAX_PER_MINUTE = 6;
const RSS_STEP_WINDOW_MS = 60_000;

const SAMPLER_STATE_KEY = "__huWebMemorySamplerState";

export type WebMemorySampleReason = "interval" | "rss_step" | "sitemap_boundary";
export type SitemapMemoryBoundary = "start" | "completion";

export interface WebMemorySamplerTimer {
  unref?: () => void;
}

export interface WebMemorySamplerDependencies {
  readonly nowMs: () => number;
  readonly readMemory: () => NodeJS.MemoryUsage;
  readonly readEnv: () => NodeJS.ProcessEnv;
  readonly readUptimeSeconds: () => number;
  readonly readPid: () => number;
  readonly writeLine: (line: string) => void;
  readonly readCgroupFile: CgroupMemoryFileReader;
  readonly readProcStatusFile: ProcStatusFileReader;
  readonly readV8Memory: () => V8MemorySample;
}

interface SamplerState {
  started: boolean;
  timer: WebMemorySamplerTimer | null;
  clearTimer: () => void;
  lastEmittedRss: number | null;
  stepAtMs: number[];
  deps: WebMemorySamplerDependencies;
}

export interface WebMemorySamplerStartOptions {
  readonly setIntervalFn?: (callback: () => void, delayMs: number) => WebMemorySamplerTimer;
  readonly clearIntervalFn?: (timer: WebMemorySamplerTimer) => void;
  readonly nowMs?: () => number;
  readonly readMemory?: () => NodeJS.MemoryUsage;
  readonly readEnv?: () => NodeJS.ProcessEnv;
  readonly readUptimeSeconds?: () => number;
  readonly readPid?: () => number;
  readonly writeLine?: (line: string) => void;
  readonly readCgroupFile?: CgroupMemoryFileReader;
  readonly readProcStatusFile?: ProcStatusFileReader;
  readonly readV8Memory?: () => V8MemorySample;
}

const MEMORY_SAMPLE_FIELDS = [
  "kind",
  "source",
  "operation",
  "reason",
  "boundary",
  "occurredAt",
  "pid",
  "instanceId",
  "processStartedAt",
  "uptimeSeconds",
  "rss",
  "heapUsed",
  "heapTotal",
  "external",
  "arrayBuffers",
  "cgroupMemoryCurrentBytes",
  "cgroupMemoryLimitBytes",
  "limitBytes",
  "pressure",
  "activeSitemapBuilds",
  "activeSeoMetadataOperations",
  "activeSeoEligibilityOperations",
  "waitingSeoMetadataEligibilityOperations",
  "activeSeoMetadataEligibilityPermits",
  "peakWaitingSeoMetadataEligibilityOperations",
  "activeSeoEvidenceFetches",
  "waitingSeoEvidenceFetches",
  "activeSeoMetadataDedupeKeys",
  "activeSeoMetadataDedupeFollowers",
  "seoMetadataDedupeHits",
  "seoMetadataDedupeBypasses",
  "peakSeoMetadataDedupeKeys",
  "peakSeoMetadataDedupeFollowers",
  "sitemapSingleFlightBuilds",
  "sitemapSingleFlightJoins",
  "sitemapSingleFlightInFlight",
  "cgroupMemoryAnonBytes",
  "cgroupMemoryFileBytes",
  "cgroupMemoryKernelBytes",
  "cgroupMemorySocketBytes",
  "cgroupMemoryInactiveFileBytes",
  "cgroupMemoryActiveFileBytes",
  "cgroupMemoryPeakBytes",
  "cgroupMemoryMaxEvents",
  "cgroupMemoryOomEvents",
  "cgroupMemoryOomKillEvents",
  "processRssAnonBytes",
  "processRssFileBytes",
  "processRssShmemBytes",
  "processThreadCount",
  "v8TotalPhysicalSizeBytes",
  "v8TotalHeapSizeBytes",
  "v8UsedHeapSizeBytes",
  "v8HeapSizeLimitBytes",
  "v8MallocedMemoryBytes",
  "v8PeakMallocedMemoryBytes",
  "v8ExternalMemoryBytes",
  "v8NativeContextCount",
  "v8DetachedContextCount",
  "v8OldSpaceUsedBytes",
  "v8OldSpaceAllocatedBytes",
  "v8LargeObjectSpaceUsedBytes",
  "v8LargeObjectSpaceAllocatedBytes",
  "v8CodeSpaceUsedBytes",
  "v8CodeSpaceAllocatedBytes",
] as const;

export function shouldStartWebMemorySampler(runtime: string | undefined): boolean {
  return runtime === "nodejs";
}

export function writeMemorySampleStdout(line: string): void {
  try {
    const text = line.endsWith("\n") ? line : `${line}\n`;
    writeSync(1, text);
  } catch {
    // A closed or broken stdout must not fail the request that triggered the sample.
  }
}

function defaultDependencies(): WebMemorySamplerDependencies {
  return {
    nowMs: () => Date.now(),
    readMemory: () => process.memoryUsage(),
    readEnv: () => process.env,
    readUptimeSeconds: () => process.uptime(),
    readPid: () => process.pid,
    writeLine: writeMemorySampleStdout,
    readCgroupFile: defaultCgroupMemoryFileReader,
    readProcStatusFile: defaultProcStatusFileReader,
    readV8Memory: readV8MemorySample,
  };
}

function samplerState(): SamplerState {
  const host = globalThis as unknown as Record<string, SamplerState | undefined>;
  const existing = host[SAMPLER_STATE_KEY];
  if (existing) {
    return existing;
  }
  const created: SamplerState = {
    started: false,
    timer: null,
    clearTimer: () => undefined,
    lastEmittedRss: null,
    stepAtMs: [],
    deps: defaultDependencies(),
  };
  host[SAMPLER_STATE_KEY] = created;
  return created;
}

function applyDependencies(options: WebMemorySamplerStartOptions | undefined): void {
  if (!options) {
    return;
  }
  const current = samplerState().deps;
  samplerState().deps = {
    nowMs: options.nowMs ?? current.nowMs,
    readMemory: options.readMemory ?? current.readMemory,
    readEnv: options.readEnv ?? current.readEnv,
    readUptimeSeconds: options.readUptimeSeconds ?? current.readUptimeSeconds,
    readPid: options.readPid ?? current.readPid,
    writeLine: options.writeLine ?? current.writeLine,
    readCgroupFile: options.readCgroupFile ?? current.readCgroupFile,
    readProcStatusFile: options.readProcStatusFile ?? current.readProcStatusFile,
    readV8Memory: options.readV8Memory ?? current.readV8Memory,
  };
}

function pruneStepTimestamps(nowMs: number): number[] {
  const current = samplerState();
  current.stepAtMs = current.stepAtMs.filter((stamp) => nowMs - stamp <= RSS_STEP_WINDOW_MS);
  return current.stepAtMs;
}

function recordEmittedRss(rss: number): void {
  samplerState().lastEmittedRss = rss;
}

const NULL_PROC_STATUS: ProcStatusMemory = {
  rssAnonBytes: null,
  rssFileBytes: null,
  rssShmemBytes: null,
  threadCount: null,
};

const NULL_V8_MEMORY: V8MemorySample = {
  totalPhysicalSizeBytes: null,
  totalHeapSizeBytes: null,
  usedHeapSizeBytes: null,
  heapSizeLimitBytes: null,
  mallocedMemoryBytes: null,
  peakMallocedMemoryBytes: null,
  externalMemoryBytes: null,
  nativeContextCount: null,
  detachedContextCount: null,
  oldSpaceUsedBytes: null,
  oldSpaceAllocatedBytes: null,
  largeObjectSpaceUsedBytes: null,
  largeObjectSpaceAllocatedBytes: null,
  codeSpaceUsedBytes: null,
  codeSpaceAllocatedBytes: null,
};

function readSampleDiagnostics(deps: WebMemorySamplerDependencies): {
  cgroup: ReturnType<typeof readCgroupMemoryBytes>;
  proc: ProcStatusMemory;
  v8: V8MemorySample;
} {
  let cgroup: ReturnType<typeof readCgroupMemoryBytes>;
  try {
    cgroup = readCgroupMemoryBytes(deps.readCgroupFile);
  } catch {
    cgroup = {
      currentBytes: null,
      limitBytes: null,
      anonBytes: null,
      fileBytes: null,
      kernelBytes: null,
      socketBytes: null,
      inactiveFileBytes: null,
      activeFileBytes: null,
      peakBytes: null,
      maxEvents: null,
      oomEvents: null,
      oomKillEvents: null,
    };
  }
  let proc = NULL_PROC_STATUS;
  try {
    proc = readProcStatusMemory(deps.readProcStatusFile);
  } catch {
    proc = NULL_PROC_STATUS;
  }
  let v8 = NULL_V8_MEMORY;
  try {
    v8 = deps.readV8Memory();
  } catch {
    v8 = NULL_V8_MEMORY;
  }
  return { cgroup, proc, v8 };
}

export function buildWebMemorySampleRecord(input: {
  readonly reason: WebMemorySampleReason;
  readonly boundary?: SitemapMemoryBoundary;
  readonly nowMs?: number;
}): Record<string, string | number | null> {
  const deps = samplerState().deps;
  const nowMs = input.nowMs ?? deps.nowMs();
  const memory = deps.readMemory();
  const snapshot = readWebProcessMemorySnapshot(
    deps.readEnv(),
    memory,
    nowMs,
    deps.readUptimeSeconds(),
    deps.readPid(),
  );
  const workload = readWebWorkloadGauges();
  const diagnostics = readSampleDiagnostics(deps);
  const arrayBuffers =
    Number.isFinite(memory.arrayBuffers) && memory.arrayBuffers >= 0
      ? Math.floor(memory.arrayBuffers)
      : 0;
  const record: Record<string, string | number | null> = {
    kind: "web_system_health",
    source: "web",
    operation: "memory_sample",
    reason: input.reason,
    occurredAt: new Date(nowMs).toISOString(),
    pid: snapshot.pid,
    instanceId: snapshot.instanceId,
    processStartedAt: snapshot.processStartedAt,
    uptimeSeconds: snapshot.uptimeSeconds,
    rss: snapshot.rss,
    heapUsed: snapshot.heapUsed,
    heapTotal: snapshot.heapTotal,
    external: snapshot.external,
    arrayBuffers,
    cgroupMemoryCurrentBytes: diagnostics.cgroup.currentBytes,
    cgroupMemoryLimitBytes: diagnostics.cgroup.limitBytes,
    limitBytes: snapshot.limitBytes,
    pressure: snapshot.pressure,
    activeSitemapBuilds: workload.activeSitemapBuilds,
    activeSeoMetadataOperations: workload.activeSeoMetadataOperations,
    activeSeoEligibilityOperations: workload.activeSeoEligibilityOperations,
    waitingSeoMetadataEligibilityOperations: workload.waitingSeoMetadataEligibilityOperations,
    activeSeoMetadataEligibilityPermits: workload.activeSeoMetadataEligibilityPermits,
    peakWaitingSeoMetadataEligibilityOperations:
      workload.peakWaitingSeoMetadataEligibilityOperations,
    activeSeoEvidenceFetches: workload.activeSeoEvidenceFetches,
    waitingSeoEvidenceFetches: workload.waitingSeoEvidenceFetches,
    activeSeoMetadataDedupeKeys: workload.activeSeoMetadataDedupeKeys,
    activeSeoMetadataDedupeFollowers: workload.activeSeoMetadataDedupeFollowers,
    seoMetadataDedupeHits: workload.seoMetadataDedupeHits,
    seoMetadataDedupeBypasses: workload.seoMetadataDedupeBypasses,
    peakSeoMetadataDedupeKeys: workload.peakSeoMetadataDedupeKeys,
    peakSeoMetadataDedupeFollowers: workload.peakSeoMetadataDedupeFollowers,
    sitemapSingleFlightBuilds: workload.sitemapSingleFlightBuilds,
    sitemapSingleFlightJoins: workload.sitemapSingleFlightJoins,
    sitemapSingleFlightInFlight: workload.sitemapSingleFlightInFlight,
    cgroupMemoryAnonBytes: diagnostics.cgroup.anonBytes,
    cgroupMemoryFileBytes: diagnostics.cgroup.fileBytes,
    cgroupMemoryKernelBytes: diagnostics.cgroup.kernelBytes,
    cgroupMemorySocketBytes: diagnostics.cgroup.socketBytes,
    cgroupMemoryInactiveFileBytes: diagnostics.cgroup.inactiveFileBytes,
    cgroupMemoryActiveFileBytes: diagnostics.cgroup.activeFileBytes,
    cgroupMemoryPeakBytes: diagnostics.cgroup.peakBytes,
    cgroupMemoryMaxEvents: diagnostics.cgroup.maxEvents,
    cgroupMemoryOomEvents: diagnostics.cgroup.oomEvents,
    cgroupMemoryOomKillEvents: diagnostics.cgroup.oomKillEvents,
    processRssAnonBytes: diagnostics.proc.rssAnonBytes,
    processRssFileBytes: diagnostics.proc.rssFileBytes,
    processRssShmemBytes: diagnostics.proc.rssShmemBytes,
    processThreadCount: diagnostics.proc.threadCount,
    v8TotalPhysicalSizeBytes: diagnostics.v8.totalPhysicalSizeBytes,
    v8TotalHeapSizeBytes: diagnostics.v8.totalHeapSizeBytes,
    v8UsedHeapSizeBytes: diagnostics.v8.usedHeapSizeBytes,
    v8HeapSizeLimitBytes: diagnostics.v8.heapSizeLimitBytes,
    v8MallocedMemoryBytes: diagnostics.v8.mallocedMemoryBytes,
    v8PeakMallocedMemoryBytes: diagnostics.v8.peakMallocedMemoryBytes,
    v8ExternalMemoryBytes: diagnostics.v8.externalMemoryBytes,
    v8NativeContextCount: diagnostics.v8.nativeContextCount,
    v8DetachedContextCount: diagnostics.v8.detachedContextCount,
    v8OldSpaceUsedBytes: diagnostics.v8.oldSpaceUsedBytes,
    v8OldSpaceAllocatedBytes: diagnostics.v8.oldSpaceAllocatedBytes,
    v8LargeObjectSpaceUsedBytes: diagnostics.v8.largeObjectSpaceUsedBytes,
    v8LargeObjectSpaceAllocatedBytes: diagnostics.v8.largeObjectSpaceAllocatedBytes,
    v8CodeSpaceUsedBytes: diagnostics.v8.codeSpaceUsedBytes,
    v8CodeSpaceAllocatedBytes: diagnostics.v8.codeSpaceAllocatedBytes,
  };
  if (input.boundary) {
    record.boundary = input.boundary;
  }
  return record;
}

function emitSample(input: {
  readonly reason: WebMemorySampleReason;
  readonly boundary?: SitemapMemoryBoundary;
  readonly nowMs?: number;
}): boolean {
  try {
    const record: Record<string, string | number | object | null> = buildWebMemorySampleRecord(input);
    try {
      const allocations = takeWebAllocationDiagnosticSample();
      if (allocations) record.allocationDiagnostics = allocations;
    } catch {
      // The temporary probe must not suppress the existing memory sample.
    }
    const line = JSON.stringify(record);
    samplerState().deps.writeLine(line);
    const rss = record.rss;
    if (typeof rss === "number") {
      recordEmittedRss(rss);
    }
    return true;
  } catch {
    return false;
  }
}

export function emitWebMemoryIntervalSample(nowMs?: number): void {
  emitSample({ reason: "interval", ...(nowMs !== undefined ? { nowMs } : {}) });
}

export function recordSitemapMemoryBoundary(boundary: SitemapMemoryBoundary, nowMs?: number): void {
  emitSample({
    reason: "sitemap_boundary",
    boundary,
    ...(nowMs !== undefined ? { nowMs } : {}),
  });
}

export function considerWebMemoryRssStep(nowMs?: number): void {
  try {
    const deps = samplerState().deps;
    const at = nowMs ?? deps.nowMs();
    const rss = readWebProcessMemorySnapshot(
      deps.readEnv(),
      deps.readMemory(),
      at,
      deps.readUptimeSeconds(),
      deps.readPid(),
    ).rss;
    const baseline = samplerState().lastEmittedRss;
    if (baseline === null || rss - baseline < WEB_MEMORY_RSS_STEP_BYTES) {
      return;
    }
    const recent = pruneStepTimestamps(at);
    const previous = recent[recent.length - 1];
    if (previous !== undefined && at - previous < WEB_MEMORY_RSS_STEP_MIN_GAP_MS) {
      return;
    }
    if (recent.length >= WEB_MEMORY_RSS_STEP_MAX_PER_MINUTE) {
      return;
    }
    const wrote = emitSample({ reason: "rss_step", nowMs: at });
    if (wrote) {
      samplerState().stepAtMs.push(at);
      pruneStepTimestamps(at);
    }
  } catch {
    // Step logging is diagnostic only.
  }
}

function intervalTick(): void {
  emitWebMemoryIntervalSample();
}

export function startWebMemorySampler(options?: WebMemorySamplerStartOptions): void {
  const current = samplerState();
  if (current.started) {
    return;
  }
  applyDependencies(options);
  const setIntervalFn =
    options?.setIntervalFn ??
    ((callback, delayMs) => setInterval(callback, delayMs) as unknown as WebMemorySamplerTimer);
  const clearIntervalFn =
    options?.clearIntervalFn ??
    ((timer) => {
      clearInterval(timer as unknown as ReturnType<typeof setInterval>);
    });
  const timer = setIntervalFn(intervalTick, WEB_MEMORY_SAMPLE_INTERVAL_MS);
  try {
    timer.unref?.();
  } catch {
    // unref is an optimization. Sampling still stops with the process.
  }
  current.timer = timer;
  current.clearTimer = () => {
    clearIntervalFn(timer);
  };
  current.started = true;
  intervalTick();
}

export function stopWebMemorySamplerForTests(): void {
  const current = samplerState();
  if (current.timer) {
    try {
      current.clearTimer();
    } catch {
      // Test cleanup must not hide a sampler fault.
    }
  }
  current.timer = null;
  current.clearTimer = () => undefined;
  current.started = false;
}

export function resetWebMemorySamplerForTests(): void {
  stopWebMemorySamplerForTests();
  const current = samplerState();
  current.lastEmittedRss = null;
  current.stepAtMs = [];
  current.deps = defaultDependencies();
  resetSeoOperationGaugesForTests();
  resetSeoMetadataEligibilityGateForTests();
  resetSeoEvidenceFetchGateForTests();
  resetSeoMetadataInflightDedupeForTests();
}

export function webMemorySamplerStartedForTests(): boolean {
  return samplerState().started;
}

export async function withSeoMetadataOperation<T>(work: () => Promise<T>): Promise<T> {
  enterSeoMetadataOperation();
  try {
    return await work();
  } finally {
    considerWebMemoryRssStep();
    leaveSeoMetadataOperation();
  }
}

export async function withSeoEligibilityOperation<T>(work: () => Promise<T>): Promise<T> {
  enterSeoEligibilityOperation();
  try {
    return await work();
  } finally {
    considerWebMemoryRssStep();
    leaveSeoEligibilityOperation();
  }
}

export function memorySampleFieldNames(): readonly string[] {
  return MEMORY_SAMPLE_FIELDS;
}
