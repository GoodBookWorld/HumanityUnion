/**
 * Temporary, Node-started WEB probe. This module is also imported by universal
 * fetch code, so it has no Node dependencies and is inert until Node startup
 * installs process-local state. Numeric tickets never reference HTTP objects.
 */
export const WEB_ALLOCATION_MAX_TIMINGS = 256;
export const WEB_ALLOCATION_MAX_BYTE_SAMPLES = 16;
export const WEB_ALLOCATION_BYTE_WINDOW_MS = 30_000;
export const WEB_ALLOCATION_MAX_CODE_UNITS = 2 * 1024 * 1024;
export const WEB_ALLOCATION_MAX_LOG_BYTES = 4096;

const outbound = [
  "catalog", "evidence", "ct", "plp", "blog", "initiative", "seo-override",
  "legal", "registry", "brand", "other-api",
] as const;
export type WebAllocationFamily = (typeof outbound)[number];
const inbound = [
  "html", "rsc", "prefetch",
  "initiative-html", "initiative-rsc", "initiative-prefetch",
  "election-html", "election-rsc", "election-prefetch",
  "blog-html", "blog-rsc", "blog-prefetch", "image", "other-http",
] as const;
const locales = ["en", "ar", "de", "es", "fr", "he", "ka", "pt", "uk", "zh-hant", "other"] as const;
type InboundClass = "html" | "rsc" | "prefetch";

type Measure = [count: number, sum: number, max: number];
type Bucket = {
  starts: number; finishes: number; aborts: number; active: number; peak: number;
  timingSkipped: number; bytesSkipped: number;
  status: [number, number, number, number, number];
  elapsed: Measure; fetch: Measure; body: Measure; parse: Measure; json: Measure;
  declared: Measure; decoded: Measure;
};
type Slot = { id: number; bucket: number; started: number; phase: number };
type State = {
  epoch: number;
  nextTicket: number;
  expiresAt: number;
  now: () => number;
  monotonic: () => number;
  detach?: () => void;
  buckets: Bucket[];
  slots: Slot[];
  free: number[];
  localeStarts: number[];
  byteTimes: Float64Array;
  byteCount: number;
  byteNext: number;
};
const root = globalThis as typeof globalThis & {
  __huWebAllocationDiagnostic?: State;
  __huWebAllocationDiagnosticEpoch?: number;
};

function bucket(active = 0): Bucket {
  return {
    starts: 0, finishes: 0, aborts: 0, active, peak: active, timingSkipped: 0, bytesSkipped: 0,
    status: [0, 0, 0, 0, 0], elapsed: [0, 0, 0], fetch: [0, 0, 0], body: [0, 0, 0],
    parse: [0, 0, 0], json: [0, 0, 0], declared: [0, 0, 0], decoded: [0, 0, 0],
  };
}

function utcExpiry(raw: string | undefined): number {
  if (!raw || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(raw)) return NaN;
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return NaN;
  return new Date(parsed).toISOString() === (raw.length === 20 ? `${raw.slice(0, -1)}.000Z` : raw)
    ? parsed : NaN;
}

export function stopWebAllocationDiagnostics(): void {
  const prior = root.__huWebAllocationDiagnostic;
  if (!prior) return;
  delete root.__huWebAllocationDiagnostic;
  prior.detach?.();
}

function live(): State | undefined {
  const state = root.__huWebAllocationDiagnostic;
  if (!state || state.now() < state.expiresAt) return state;
  stopWebAllocationDiagnostics();
  return undefined;
}

export function isWebAllocationDiagnosticsActive(): boolean {
  return live() !== undefined;
}

/** Install once per enabled Node process; never enable from a fetch path. */
export function startWebAllocationDiagnostics(
  expiry: string | undefined,
  options?: { now?: () => number; monotonic?: () => number; detach?: () => void },
): boolean {
  if (live()) return false;
  const expiresAt = utcExpiry(expiry);
  const now = options?.now ?? Date.now;
  if (!Number.isFinite(expiresAt) || expiresAt <= now()) return false;
  const epoch = (root.__huWebAllocationDiagnosticEpoch ?? 0) + 1;
  root.__huWebAllocationDiagnosticEpoch = epoch;
  root.__huWebAllocationDiagnostic = {
    epoch, nextTicket: epoch * 2 ** 40, expiresAt, now,
    monotonic: options?.monotonic ?? (() => performance.now()), detach: options?.detach,
    buckets: Array.from({ length: inbound.length + outbound.length }, () => bucket()),
    slots: Array.from({ length: WEB_ALLOCATION_MAX_TIMINGS }, () => ({ id: 0, bucket: 0, started: 0, phase: 0 })),
    free: Array.from({ length: WEB_ALLOCATION_MAX_TIMINGS }, (_, index) => index),
    localeStarts: Array(locales.length).fill(0),
    byteTimes: new Float64Array(WEB_ALLOCATION_MAX_BYTE_SAMPLES), byteCount: 0, byteNext: 0,
  };
  return true;
}

function begin(state: State, index: number, locale?: string): number {
  const row = state.buckets[index]!;
  row.starts++;
  row.peak = Math.max(row.peak, ++row.active);
  if (locale) {
    const localeIndex = locales.indexOf(locale.toLowerCase() as (typeof locales)[number]);
    state.localeStarts[localeIndex < 0 ? locales.length - 1 : localeIndex]!++;
  }
  const slot = state.free.pop();
  if (slot === undefined) {
    row.timingSkipped++;
    // Even when detailed timing is full, count active/start/finish. This
    // counter-only ticket contains only epoch and bucket, not timing or identity.
    return -(state.epoch * 32 + index + 1);
  }
  state.nextTicket += WEB_ALLOCATION_MAX_TIMINGS;
  const record = state.slots[slot]!;
  record.id = state.nextTicket + slot;
  record.bucket = index;
  record.started = record.phase = state.monotonic();
  return record.id;
}

export function beginWebAllocation(family: WebAllocationFamily, locale?: string): number {
  const state = live();
  return state ? begin(state, inbound.length + outbound.indexOf(family), locale) : 0;
}

// All string classification is after the enabled check. Only fixed labels can
// enter state, and only explicit known locale tags are distinguished.
export function beginWebApiAllocation(path: string, method = "GET"): number {
  const state = live();
  if (!state || path.length > 2048) return 0;
  const exactPath = path.split("?", 1)[0]!;
  let family: WebAllocationFamily;
  if (exactPath === "/api/v1/public/media-plp/resolve" && (method === "POST" || method === "GET")) family = "plp";
  else if (method !== "GET") return 0;
  else if (exactPath.startsWith("/api/v1/translations/resolve/")) family = "ct";
  else if (/^\/api\/v1\/public\/blog\/[^/]+$/.test(exactPath)) family = "blog";
  else if (/^\/api\/v1\/public\/initiatives(?:\/[^/]+(?:\/experience)?)?$/.test(exactPath)) family = "initiative";
  else if (exactPath.startsWith("/api/v1/public/seo/page-overrides/")) family = "seo-override";
  else if (/^\/api\/v1\/public(?:\/|$)/.test(exactPath)) family = "other-api";
  else return 0;
  const locale = /[?&](?:locale|language)=([A-Za-z0-9-]{1,16})(?=&|$)/.exec(path)?.[1];
  return begin(state, inbound.length + outbound.indexOf(family), locale);
}

export function beginWebHttpAllocation(target: string | undefined, requestClass: InboundClass): number {
  const state = live();
  if (!state) return 0;
  const pathname = target?.slice(0, 2048).split("?", 1)[0] ?? "";
  const prefix = /^\/([A-Za-z0-9-]{2,12})(?=\/|$)/.exec(pathname)?.[1];
  const localeIndex = prefix ? locales.indexOf(prefix.toLowerCase() as (typeof locales)[number]) : -1;
  const supportedLocale = localeIndex >= 0 && localeIndex < locales.length - 1 ? prefix : undefined;
  const path = supportedLocale ? pathname.slice(supportedLocale.length + 1) || "/" : pathname;
  let family: (typeof inbound)[number] = requestClass;
  if (path === "/_next/image") family = "image";
  else if (/^\/initiatives\/public\/[^/]+\/election\/?$/.test(path)) family = `election-${requestClass}`;
  else if (/^\/initiatives\/public\/[^/]+\/?$/.test(path)) family = `initiative-${requestClass}`;
  else if (/^\/blog\/[^/]+\/?$/.test(path)) family = `blog-${requestClass}`;
  else if (/^\/(?:_next|api|admin|workspace)(?:\/|$)|\.[a-zA-Z0-9]{2,6}$/.test(path) || path === "/health" || !path.startsWith("/")) {
    family = "other-http";
  }
  return begin(state, inbound.indexOf(family), supportedLocale);
}

function detailed(state: State, id: number): Slot | undefined {
  if (id <= 0) return undefined;
  const record = state.slots[id % WEB_ALLOCATION_MAX_TIMINGS];
  return record?.id === id ? record : undefined;
}

function rowFor(state: State, id: number): Bucket | undefined {
  if (id >= 0) {
    const record = detailed(state, id);
    return record ? state.buckets[record.bucket] : undefined;
  }
  const index = -id - state.epoch * 32 - 1;
  return index < 0 ? undefined : state.buckets[index];
}

function accumulate(metric: Measure, value: number): void {
  metric[0]++;
  metric[1] += value;
  metric[2] = Math.max(metric[2], value);
}

function elapsed(start: number, end: number): number {
  return Math.max(0, Math.round((end - start) * 10));
}

/** Scan only the already-read text. Do not allocate an encoded copy. */
function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

function statusAndLength(row: Bucket, status?: number, length?: string | number | string[]): void {
  const statusClass = Math.floor((status ?? 0) / 100);
  if (statusClass >= 1 && statusClass <= 5) row.status[statusClass - 1]!++;
  if ((typeof length === "string" && /^\d{1,15}$/.test(length)) || typeof length === "number") {
    const bytes = Number(length);
    if (Number.isSafeInteger(bytes) && bytes >= 0) accumulate(row.declared, bytes);
  }
}

export function noteWebAllocationResponse(id: number, response: Response): void {
  const state = id ? live() : undefined;
  if (!state) return;
  const row = rowFor(state, id);
  if (!row) return;
  statusAndLength(row, response.status, response.headers.get("content-length") ?? undefined);
  const record = detailed(state, id);
  if (record) {
    record.phase = state.monotonic();
    accumulate(row.fetch, elapsed(record.started, record.phase));
  }
}

export function noteWebAllocationBody(id: number, text?: string): void {
  const state = id ? live() : undefined;
  if (!state) return;
  const row = rowFor(state, id);
  if (!row) return;
  const record = detailed(state, id);
  if (record) accumulate(row.body, elapsed(record.phase, state.monotonic()));
  if (text !== undefined) {
    const now = state.monotonic();
    const index = state.byteNext;
    if (!record || text.length > WEB_ALLOCATION_MAX_CODE_UNITS ||
      (state.byteCount === WEB_ALLOCATION_MAX_BYTE_SAMPLES &&
        now - state.byteTimes[index]! < WEB_ALLOCATION_BYTE_WINDOW_MS)) {
      row.bytesSkipped++;
    } else {
      // Same text already allocated by the original consumer. No encoding
      // buffer, response clone, body reread, or retained string is needed.
      state.byteTimes[index] = now;
      state.byteNext = (index + 1) % WEB_ALLOCATION_MAX_BYTE_SAMPLES;
      state.byteCount = Math.min(state.byteCount + 1, WEB_ALLOCATION_MAX_BYTE_SAMPLES);
      accumulate(row.decoded, utf8ByteLength(text));
    }
  }
  if (record) record.phase = state.monotonic();
}

export function noteWebAllocationParse(id: number): void {
  const state = id ? live() : undefined;
  if (!state) return;
  const record = detailed(state, id);
  if (record) accumulate(state.buckets[record.bucket]!.parse, elapsed(record.phase, state.monotonic()));
}

/** Direct Response.json() stays direct: its stream, decoding and parse are opaque. */
export function readWebAllocationJson<T>(response: Response, id: number): Promise<T> {
  const state = id ? live() : undefined;
  if (state) {
    const row = rowFor(state, id);
    if (row) row.bytesSkipped++; // Decoded size is unavailable through Response.json().
    if (detailed(state, id)) return readTimedJson<T>(response, id, state.monotonic());
  }
  return response.json() as Promise<T>;
}

async function readTimedJson<T>(response: Response, id: number, started: number): Promise<T> {
  try {
    return await response.json() as T;
  } finally {
    const state = live();
    if (state) {
      const record = detailed(state, id);
      if (record) accumulate(state.buckets[record.bucket]!.json, elapsed(started, state.monotonic()));
    }
  }
}

export function endWebAllocation(id: number, aborted = false, status?: number, length?: string | number | string[]): void {
  const state = id ? live() : undefined;
  if (!state) return;
  const row = rowFor(state, id);
  if (!row || row.active === 0) return;
  row.active--;
  if (aborted) row.aborts++;
  else row.finishes++;
  statusAndLength(row, status, length);
  const record = detailed(state, id);
  if (record) {
    accumulate(row.elapsed, elapsed(record.started, state.monotonic()));
    record.id = 0;
    state.free.push(id % WEB_ALLOCATION_MAX_TIMINGS);
  }
}

/**
 * Compact sparse rows (byte counts, statuses, and tenths of a millisecond).
 * A sample resets interval counters, not active counts or the rolling budget.
 * The serialized field itself (including key and comma) is capped at 4 KiB.
 */
export function takeWebAllocationDiagnosticSample(): object | undefined {
  const state = live();
  if (!state) return undefined;
  const report: {
    version: 1; omitted: number; timingSlots: number; localeStarts: Record<string, number>;
    rows: Record<string, object>;
  } = {
    version: 1, omitted: 0, timingSlots: WEB_ALLOCATION_MAX_TIMINGS - state.free.length,
    localeStarts: {}, rows: {},
  };
  for (let i = 0; i < locales.length; i++) {
    if (state.localeStarts[i]) report.localeStarts[locales[i]!] = state.localeStarts[i]!;
    state.localeStarts[i] = 0;
  }
  const indices = state.buckets.map((_, i) => i).sort((a, b) => {
    const weight = (row: Bucket) => row.decoded[2] || row.declared[2] || row.peak;
    return weight(state.buckets[b]!) - weight(state.buckets[a]!);
  });
  let size = JSON.stringify(report).length + ",\"allocationDiagnostics\":".length + 4; // reserve omission digits
  for (const i of indices) {
    const row = state.buckets[i]!;
    if (!row.starts && !row.active && !row.finishes && !row.aborts) continue;
    const name = i < inbound.length ? `in:${inbound[i]}` : `out:${outbound[i - inbound.length]}`;
    const output: Record<string, number | number[]> = {
      started: row.starts, finished: row.finishes, aborted: row.aborts, active: row.active, peak: row.peak,
    };
    if (row.timingSkipped) output.timingSkipped = row.timingSkipped;
    if (row.bytesSkipped) output.bytesSkipped = row.bytesSkipped;
    if (row.status.some(Boolean)) output.status1xxTo5xx = row.status;
    for (const key of ["elapsed", "fetch", "body", "parse", "json", "declared", "decoded"] as const) {
      if (row[key][0]) output[`${key}${key === "declared" || key === "decoded" ? "Bytes" : "TenthMs"}`] = row[key];
    }
    const length = JSON.stringify(name).length + JSON.stringify(output).length + 2;
    if (size + length <= WEB_ALLOCATION_MAX_LOG_BYTES) {
      report.rows[name] = output;
      size += length;
    } else {
      report.omitted++;
    }
    // In-flight tickets refer to the index. Carry its live count into the next
    // sample and use that count as the new high-water baseline.
    state.buckets[i] = bucket(row.active);
  }
  return report;
}
