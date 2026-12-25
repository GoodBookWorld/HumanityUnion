/**
 * HU-MEM-16D.1A — targeted local validation on the existing standalone build.
 *
 * From the repo root, after the standalone build with
 * NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:39761:
 *   node apps/web/scripts/benchmark-allocation-diagnostics-16d1a.mjs
 *
 * Loopback only. Does not deploy, activate Production, or force GC.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { access } from "node:fs/promises";
import { Agent, createServer, request } from "node:http";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { StringDecoder } from "node:string_decoder";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SERVER = fileURLToPath(new URL("../.next/standalone/apps/web/server.js", import.meta.url));
const CATALOG = JSON.parse(readFileSync(new URL("../src/features/i18n/messages/ar.json", import.meta.url), "utf8"));
const HOST = "127.0.0.1";
const API_PORT = 39761;
const API_ORIGIN = `http://${HOST}:${API_PORT}`;
const FLAG = "HU_WEB_ALLOCATION_DIAGNOSTICS_UNTIL";
const MIB = 1024 ** 2;
const MEMORY_FIELDS = ["rss", "heapUsed", "heapTotal", "external", "arrayBuffers"];
const BLOG_SLUG = "hu-fixture-post";
const BLOG_ID = "post-fixture-16d1a";
const INITIATIVE_ID = "init-fixture-16d1a";
const ELECTION_ID = "init-election-16d1a";
const LARGE_TEXT = "نص تمثيلي كبير. ".repeat(12_000);
const COVERAGE = [
  { name: "arabic-catalog", path: "/ar/contact", kind: "html", marker: "اتصل" },
  { name: "blog-detail", path: `/ar/blog/${BLOG_SLUG}`, kind: "html", marker: "منشور القياس" },
  { name: "initiative", path: `/ar/initiatives/public/${INITIATIVE_ID}`, kind: "html", marker: "مبادرة القياس" },
  { name: "election", path: `/initiatives/public/${ELECTION_ID}/election`, kind: "html", marker: "انتخاب" },
  { name: "legal", path: "/ar/privacy", kind: "html", marker: "خصوصية القياس" },
  { name: "media-plp", path: "/ar/media", kind: "html", marker: "إعلام" },
  { name: "seo-override", path: "/support", kind: "html", marker: "عنوان الدعم البديل" },
  { name: "image", path: "/_next/image?url=%2Fbrand%2Flogo-512.png&w=64&q=75", kind: "image" },
];

const { values } = parseArgs({
  options: {
    port: { type: "string", default: "39762" },
    pairs: { type: "string", default: "3" },
    "workload-seconds": { type: "string", default: "90" },
    "idle-seconds": { type: "string", default: "60" },
    "coverage-only": { type: "boolean" },
    "memory-only": { type: "boolean" },
    json: { type: "boolean" },
  },
});

function positiveInt(value, name, maximum) {
  const parsed = Number(value);
  assert(/^[1-9]\d*$/.test(value) && parsed <= maximum, `${name} must be 1–${maximum}`);
  return parsed;
}

const webPort = positiveInt(values.port, "--port", 65535);
const pairs = positiveInt(values.pairs, "--pairs", 6);
const workloadSeconds = positiveInt(values["workload-seconds"], "--workload-seconds", 300);
const idleSeconds = positiveInt(values["idle-seconds"], "--idle-seconds", 180);
assert.notEqual(webPort, API_PORT);
assert(workloadSeconds >= 90, "workload must last at least 90 seconds");
assert(idleSeconds >= 60, "idle observation must last at least 60 seconds");
const webOrigin = `http://${HOST}:${webPort}`;

function language(locale, englishName, nativeName, textDirection, aliases, seoIndexingEnabled) {
  return {
    languageId: `lang-${locale}`, locale, englishName, nativeName, textDirection, aliases,
    seoIndexingEnabled, fallbackLocale: "en", uiTranslationStatus: "ready",
    contentTranslationEnabled: locale === "ar", pwaPersistedReadingEnabled: false,
    pwaPersistedReadingReady: false,
  };
}

function envelope(data) {
  return { success: true, data, meta: {}, links: {}, message: "" };
}

function blogPost() {
  return {
    postId: BLOG_ID,
    slug: BLOG_SLUG,
    title: "منشور القياس",
    excerpt: "مقتطف تمثيلي",
    content: `<p>${LARGE_TEXT}</p>`,
    coverImage: null,
    author: { displayName: "Fixture Author" },
    publishedAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-02T00:00:00.000Z",
    category: { categoryId: "cat-fixture", slug: "fixture", name: "Fixture" },
    tags: ["fixture"],
    originalLanguage: "ar",
    reactionCounts: { helpful: 0, notHelpful: 0 },
    commentCount: 0,
    seo: {
      title: "منشور القياس",
      description: "مقتطف تمثيلي",
      canonicalPath: `/blog/${BLOG_SLUG}`,
      socialTitle: "منشور القياس",
      socialDescription: "مقتطف تمثيلي",
      socialImage: null,
    },
  };
}

function initiative(id, election) {
  return {
    initiativeId: id,
    title: election ? "انتخاب القياس" : "مبادرة القياس",
    description: election ? "وصف الانتخاب" : "وصف المبادرة",
    status: "active",
    metadata: {
      category: "community",
      tags: [],
      region: "global",
      language: "ar",
      communitySlug: "fixture",
      activityArea: "other",
      ...(election ? { ballotMode: "SUPPORT" } : {}),
    },
    lifecycleProfile: election ? "PUBLIC_CHOICE" : "STANDARD",
    stewardDisplayName: "Fixture Steward",
    createdAt: "2026-12-01T00:00:00.000Z",
    currentVersion: 1,
  };
}

function translation(kind, id) {
  return {
    presentationMode: "preferred_translation",
    content: {
      title: kind === "blog_post" ? "عنوان مترجم" : "عنوان المبادرة المترجم",
      description: LARGE_TEXT.slice(0, 4000),
      excerpt: "مقتطف مترجم",
      contentHtml: `<p>${LARGE_TEXT}</p>`,
    },
    activeLanguage: "ar",
    originalLanguage: "ar",
    originalContent: { title: id, description: "canonical" },
    translation: null,
    isMachineTranslated: false,
    isStale: false,
    canViewOriginal: true,
    canViewTranslation: false,
  };
}

function mediaCenter() {
  return {
    overview: { title: "إعلام", summary: "ملخص", points: [] },
    trustedMediaCategories: [],
    trustedMedia: [],
    factChecking: [],
    propagandaAnalysis: [],
    initiativeFlow: { title: "مسار", summary: "ملخص", diagramSvg: "", stages: [] },
    selectionPrinciples: [],
    faq: [],
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

function fixtureData(url, method, body) {
  const locale = url.searchParams.get("locale") ?? url.searchParams.get("language");
  if (url.pathname === "/api/v1/languages" && !url.search) {
    return envelope({ languages: [
      language("en", "English", "English", "ltr", ["en-US"], false),
      language("ar", "Arabic", "العربية", "rtl", ["ar-EG"], true),
    ] });
  }
  if (url.pathname === "/api/v1/web-ui-message-packs" && locale === "ar") {
    return envelope(url.searchParams.get("view") === "evidence"
      ? { locale, topLevelKeyCount: Object.keys(CATALOG).length }
      : { locale, messages: CATALOG, source: "remote" });
  }
  if (url.pathname === "/api/v1/brand-localization" && ["en", "ar"].includes(locale)) {
    const siteName = locale === "ar" ? "HU Benchmark Arabic Brand" : "HU Benchmark English Brand";
    return envelope({
      locale, requestedLocale: locale, siteName, shortName: siteName, slogan: "Fixture slogan",
      heroUnityQuote: "Fixture quote", seoSiteName: siteName, seoTitleSuffix: siteName,
      defaultMetaDescription: "Fixture description", openGraphBrandName: siteName,
      source: "published_locale",
    });
  }
  if (url.pathname === "/api/v1/legal-localization") {
    const documentType = url.searchParams.get("documentType");
    return envelope({
      documentType,
      locale: locale || "ar",
      requestedLocale: locale || "ar",
      canonicalSourceVersion: documentType === "terms" ? "terms-2026-03-v1" : "privacy-2026-11-v2",
      localizedBodyHtml: `<article><h1>خصوصية القياس</h1><p>${LARGE_TEXT}</p></article>`,
      source: "published_locale",
      isStaleRelativeToCanonical: false,
    });
  }
  if (url.pathname === `/api/v1/public/blog/${BLOG_SLUG}`) return envelope(blogPost());
  if (url.pathname === `/api/v1/public/initiatives/${INITIATIVE_ID}`) return envelope(initiative(INITIATIVE_ID, false));
  if (url.pathname === `/api/v1/public/initiatives/${ELECTION_ID}`) return envelope(initiative(ELECTION_ID, true));
  if (url.pathname.startsWith("/api/v1/translations/resolve/")) {
    const [, , , , kind, id] = url.pathname.split("/");
    return envelope(translation(kind, decodeURIComponent(id || "")));
  }
  if (url.pathname.startsWith("/api/v1/public/seo/page-overrides/")) {
    const family = decodeURIComponent(url.pathname.split("/")[6] || "support");
    const entityKey = decodeURIComponent(url.pathname.split("/")[7] || "support");
    return envelope({
      family, entityKey, canonicalPath: family === "support" ? "/support" : `/initiatives/public/${entityKey}`,
      fields: { seoTitle: family === "support" ? "عنوان الدعم البديل" : "عنوان المبادرة البديل" },
      mode: "customized",
    });
  }
  if (url.pathname === "/api/v1/public/knowledge/media") return envelope(mediaCenter());
  if (url.pathname === "/api/v1/preferences/me" || url.pathname === "/api/v1/auth/refresh") {
    return { success: false, data: null, meta: {}, links: {}, message: "unauthenticated fixture" };
  }
  if (url.pathname === "/api/v1/public/news") {
    return envelope({ items: [], generatedAt: "2026-12-01T00:00:00.000Z", retentionDays: 30, activeProviders: [] });
  }
  if (method === "POST" && url.pathname === "/api/v1/public/media-plp/resolve") {
    const parsed = body ? JSON.parse(body) : { locale: "ar", items: [] };
    return envelope({
      results: (parsed.items ?? []).map((item) => ({
        entityType: item.entityType,
        entityId: item.entityId,
        locale: parsed.locale || "ar",
        mode: "CANONICAL_FALLBACK",
        presentation: item.canonicalPresentation,
        canonicalVersion: "fixture-v1",
      })),
    });
  }
  return undefined;
}

let apiCounts = new Map();
let unexpectedApi = new Set();
let payloadBytes = new Map();
const api = createServer((req, res) => {
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    const url = new URL(req.url, API_ORIGIN);
    url.searchParams.sort();
    const key = `${req.method} ${url.pathname}${url.search}`;
    apiCounts.set(key, (apiCounts.get(key) ?? 0) + 1);
    const raw = Buffer.concat(chunks).toString("utf8");
    let data;
    try { data = fixtureData(url, req.method, raw); } catch { data = undefined; }
    if (data === undefined) unexpectedApi.add(key);
    const unauthenticated = data && data.success === false && data.message === "unauthenticated fixture";
    const payload = JSON.stringify(data === undefined ? { success: false, data: null, meta: {}, links: {}, message: "missing fixture" } : data);
    payloadBytes.set(key, Buffer.byteLength(payload));
    res.writeHead(data === undefined ? 404 : unauthenticated ? 401 : 200, {
      "content-type": "application/json; charset=utf-8",
      "content-length": Buffer.byteLength(payload),
      "cache-control": "no-store",
    });
    res.end(payload);
  });
});

const CHILD_BOOTSTRAP = `
  const { Socket } = require("node:net");
  const connect = Socket.prototype.connect;
  Socket.prototype.connect = function (...args) {
    const inputs = Array.isArray(args[0]) ? args[0] : args;
    const { host, port, path } = typeof inputs[0] === "object"
      ? inputs[0] : { host: inputs[1], port: inputs[0] };
    if (path || host !== ${JSON.stringify(HOST)} || ![${API_PORT}, ${webPort}].includes(Number(port))) {
      console.error("HU_BENCHMARK_BLOCKED_OUTBOUND");
      throw new Error("Benchmark permits only the two loopback endpoints");
    }
    return Reflect.apply(connect, this, args);
  };
  require(process.argv[1]);
`;

function startWeb(mode) {
  const until = mode === "enabled" ? new Date(Date.now() + 3 * 60 * 60_000).toISOString() : undefined;
  const child = spawn(process.execPath, ["--input-type=commonjs", "-e", CHILD_BOOTSTRAP, "--", SERVER], {
    cwd: ROOT,
    env: {
      NODE_ENV: "production", HOSTNAME: HOST, PORT: String(webPort),
      NEXT_PUBLIC_API_BASE_URL: API_ORIGIN, NEXT_PUBLIC_SITE_URL: webOrigin,
      NEXT_TELEMETRY_DISABLED: "1", TZ: "UTC",
      ...(until ? { [FLAG]: until } : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const samples = [];
  const recent = [];
  const logs = { lines: 0, bytes: 0, memoryLines: 0, memoryBytes: 0 };
  let ready = false;
  let blocked = false;
  let spawnError;
  for (const stream of [child.stdout, child.stderr]) {
    const decoder = new StringDecoder();
    let pending = "";
    function line(text, newline) {
      logs.lines++;
      ready ||= /\bReady in\b/.test(text);
      blocked ||= text.includes("HU_BENCHMARK_BLOCKED_OUTBOUND");
      if (text.startsWith("{")) {
        let row;
        try { row = JSON.parse(text); } catch { /* Not a memory sample. */ }
        if (row?.kind === "web_system_health" && row.operation === "memory_sample") {
          logs.memoryLines++;
          logs.memoryBytes += Buffer.byteLength(text) + Number(newline);
          samples.push(row);
          return;
        }
      }
      recent.push(text);
      if (recent.length > 12) recent.shift();
    }
    stream.on("data", (chunk) => {
      logs.bytes += chunk.length;
      const lines = (pending + decoder.write(chunk)).split("\n");
      pending = lines.pop();
      for (const text of lines) line(text, true);
    });
    stream.on("end", () => {
      pending += decoder.end();
      if (pending) line(pending, false);
    });
  }
  child.on("error", (error) => { spawnError = error; });
  const closed = new Promise((resolve) => child.once("close", resolve));
  return {
    child, samples, logs, recent,
    check() {
      if (spawnError) throw spawnError;
      assert(!blocked, "Standalone attempted non-fixture TCP");
      assert(child.exitCode === null && child.signalCode === null, "Standalone exited unexpectedly");
    },
    isReady: () => ready && samples.length > 0,
    async stop() {
      child.kill();
      const force = setTimeout(() => child.kill("SIGKILL"), 3000);
      try { await closed; } finally { clearTimeout(force); }
    },
  };
}

async function waitFor(web, predicate, timeoutMs, message) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    web.check();
    if (predicate()) return;
    await delay(50);
  }
  throw new Error(message);
}

function makeRequest(agent, item, capture) {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const req = request({
      host: HOST, port: webPort, path: item.path, agent,
      headers: {
        accept: item.kind === "image" ? "image/*" : "text/html",
        "accept-language": "ar",
        "accept-encoding": "identity",
        "user-agent": "HU-MEM-16D.1A local validation",
      },
    }, (res) => {
      let bytes = 0;
      const chunks = [];
      res.on("data", (chunk) => {
        bytes += chunk.length;
        if (bytes > 16 * MIB) req.destroy(new Error(`${item.name}: response exceeded 16 MiB`));
        else if (capture) chunks.push(chunk);
      });
      res.on("error", reject);
      res.on("end", () => resolve({
        ms: performance.now() - start, bytes, status: res.statusCode,
        contentType: res.headers["content-type"] ?? "",
        body: capture ? Buffer.concat(chunks).toString("utf8") : null,
      }));
    });
    req.on("error", reject);
    req.setTimeout(15_000, () => req.destroy(new Error(`${item.name}: timeout`)));
    req.end();
  });
}

function checkCoverage(item, response) {
  if (item.kind === "image") {
    assert.equal(response.status, 200, item.name);
    assert(String(response.contentType).startsWith("image/"), item.name);
    assert(response.bytes > 0, item.name);
    return { status: response.status, contentType: String(response.contentType).split(";")[0], bytes: response.bytes };
  }
  assert.equal(response.status, 200, `${item.name} status ${response.status}`);
  assert(response.body.includes(item.marker), `${item.name}: missing marker; title=${response.body.match(/<title>([^<]*)<\/title>/i)?.[1] ?? ""}`);
  // Next may insert a different number of streamed script tags across boots.
  // Compare the page content with those tags removed; keep raw bytes as evidence.
  const content = response.body.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
  return {
    status: response.status,
    marker: item.marker,
    title: response.body.match(/<title>([^<]*)<\/title>/i)?.[1] ?? "",
    contentSha: createHash("sha256").update(content).digest("hex"),
    rawBytes: response.bytes,
  };
}

function readPs(pid) {
  const result = spawnSync("ps", ["-p", String(pid), "-o", "time=", "-o", "rss="], { encoding: "utf8" });
  const [time, rss] = (result.stdout ?? "").trim().split(/\s+/);
  if (result.status !== 0 || !time || !Number.isFinite(Number(rss))) return null;
  const seconds = time.split(":").reduce((total, part) => total * 60 + Number(part), 0);
  return Number.isFinite(seconds) ? { cpuMs: seconds * 1000, rss: Number(rss) * 1024 } : null;
}

function summarizeMemory(rows) {
  if (!rows.length) return { samples: 0, peak: null, last: null };
  const peak = Object.fromEntries(MEMORY_FIELDS.map((key) => [key, Math.max(...rows.map((row) => row[key]))]));
  const last = Object.fromEntries(MEMORY_FIELDS.map((key) => [key, rows.at(-1)[key]]));
  return { samples: rows.length, peak, last, reasons: rows.map((row) => row.reason) };
}

function mergeDiagnostics(samples) {
  const rows = {};
  let omitted = 0;
  let maxBytes = 0;
  let timingSlotsPeak = 0;
  for (const sample of samples) {
    const diag = sample.allocationDiagnostics;
    if (!diag) continue;
    const bytes = Buffer.byteLength(JSON.stringify({ allocationDiagnostics: diag }));
    maxBytes = Math.max(maxBytes, bytes);
    omitted += diag.omitted ?? 0;
    timingSlotsPeak = Math.max(timingSlotsPeak, diag.timingSlots ?? 0);
    for (const [name, row] of Object.entries(diag.rows ?? {})) {
      const current = rows[name] ?? { started: 0, finished: 0, aborted: 0, peak: 0, bytesSkipped: 0, timingSkipped: 0 };
      current.started += row.started ?? 0;
      current.finished += row.finished ?? 0;
      current.aborted += row.aborted ?? 0;
      current.peak = Math.max(current.peak, row.peak ?? 0);
      current.bytesSkipped += row.bytesSkipped ?? 0;
      current.timingSkipped += row.timingSkipped ?? 0;
      for (const key of ["declaredBytes", "decodedBytes", "parseTenthMs", "jsonTenthMs", "fetchTenthMs", "bodyTenthMs"]) {
        if (row[key]) {
          const prev = current[key] ?? [0, 0, 0];
          current[key] = [prev[0] + row[key][0], prev[1] + row[key][1], Math.max(prev[2], row[key][2])];
        }
      }
      rows[name] = current;
    }
  }
  return { rows, omitted, maxBytes, timingSlotsPeak };
}

function latency(times) {
  const sorted = [...times].sort((a, b) => a - b);
  return {
    n: times.length,
    meanMs: times.reduce((sum, time) => sum + time, 0) / Math.max(times.length, 1),
    p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1] ?? null,
  };
}

function countsSince(before = new Map()) {
  return Object.fromEntries([...apiCounts].sort().map(([key, count]) => [key, count - (before.get(key) ?? 0)])
    .filter(([, count]) => count > 0));
}

let activeWeb;
function interrupt() { activeWeb?.child.kill(); }
process.on("SIGINT", interrupt);
process.on("SIGTERM", interrupt);

async function boot(mode) {
  apiCounts = new Map();
  unexpectedApi = new Set();
  const web = startWeb(mode);
  activeWeb = web;
  await waitFor(web, web.isReady, 20_000, "No ready standalone process with a boot memory sample");
  assert.equal(Object.hasOwn(web.samples[0], "allocationDiagnostics"), mode === "enabled");
  return web;
}

async function runCoverage(mode) {
  const web = await boot(mode);
  const agent = new Agent({ keepAlive: true, maxSockets: 4 });
  try {
    for (const item of COVERAGE) assert.equal((await makeRequest(agent, item, false)).status, 200, `${item.name} warmup`);
    apiCounts = new Map();
    unexpectedApi = new Set();
    const checks = {};
    for (const item of COVERAGE) checks[item.name] = checkCoverage(item, await makeRequest(agent, item, true));
    const concurrent = await Promise.all(Array.from({ length: 4 }, () => makeRequest(agent, COVERAGE[0], false)));
    for (const response of concurrent) assert.equal(response.status, 200);
    await delay(31_000);
    web.check();
    const sample = web.samples.at(-1);
    assert.equal(unexpectedApi.size, 0, `Unhandled fixture calls: ${[...unexpectedApi].join(", ")}`);
    return {
      mode, checks, api: countsSince(), payloadBytes: Object.fromEntries(payloadBytes),
      diagnostics: mode === "enabled" ? mergeDiagnostics(web.samples) : null,
      sampleBytes: mode === "enabled" ? Buffer.byteLength(JSON.stringify({ allocationDiagnostics: sample.allocationDiagnostics })) : 0,
      omitted: sample.allocationDiagnostics?.omitted ?? 0,
    };
  } catch (error) {
    throw new Error(`${mode} coverage: ${error.message}\n${web.recent.join("\n")}\nunexpected=${[...unexpectedApi].join(", ")}`, { cause: error });
  } finally {
    agent.destroy();
    await web.stop();
    activeWeb = undefined;
  }
}

async function pacedLoad(agent, concurrency, durationMs, times) {
  const deadline = performance.now() + durationMs;
  const workers = Array.from({ length: concurrency }, async (_, index) => {
    let step = index;
    while (performance.now() < deadline) {
      const item = COVERAGE[step % COVERAGE.length];
      step += concurrency;
      const result = await makeRequest(agent, item, false);
      assert.equal(result.status, 200, item.name);
      times.push(result.ms);
      await delay(200);
    }
  });
  await Promise.all(workers);
}

async function runMemory(mode, pair) {
  const web = await boot(mode);
  const agent = new Agent({ keepAlive: true, maxSockets: 4 });
  const times = [];
  try {
    for (const item of COVERAGE) assert.equal((await makeRequest(agent, item, false)).status, 200, item.name);
    const bootMemory = summarizeMemory(web.samples.slice(0, 1));
    const logsBefore = { ...web.logs };
    const sampleBefore = web.samples.length;
    const psBefore = readPs(web.child.pid);
    const workloadStarted = Date.now();
    const half = Math.floor(workloadSeconds * 1000 / 2);
    await pacedLoad(agent, 2, half, times);
    await pacedLoad(agent, 4, workloadSeconds * 1000 - half, times);
    const workloadEnded = Date.now();
    const psAfterLoad = readPs(web.child.pid);
    await delay(idleSeconds * 1000);
    const idleEnded = Date.now();
    web.check();
    const workloadSamples = web.samples.filter((row) => {
      const at = Date.parse(row.occurredAt);
      return at >= workloadStarted && at <= workloadEnded;
    });
    const idleSamples = web.samples.filter((row) => {
      const at = Date.parse(row.occurredAt);
      return at > workloadEnded && at <= idleEnded + 1000;
    });
    assert(workloadSamples.length >= 2, `${mode}: expected memory samples during the 90s workload`);
    assert(idleSamples.length >= 1, `${mode}: expected a memory sample during the idle interval`);
    web.samples.slice(sampleBefore).forEach((row) => {
      assert.equal(Object.hasOwn(row, "allocationDiagnostics"), mode === "enabled");
    });
    return {
      pair, mode, latency: latency(times),
      cpuMs: psBefore && psAfterLoad ? Math.max(0, psAfterLoad.cpuMs - psBefore.cpuMs) : null,
      memory: {
        boot: bootMemory,
        workload: summarizeMemory(workloadSamples),
        idle: summarizeMemory(idleSamples),
      },
      logs: {
        lines: web.logs.lines - logsBefore.lines,
        bytes: web.logs.bytes - logsBefore.bytes,
        memoryLines: web.logs.memoryLines - logsBefore.memoryLines,
        memoryBytes: web.logs.memoryBytes - logsBefore.memoryBytes,
      },
      diagnostics: mode === "enabled" ? mergeDiagnostics(web.samples.slice(sampleBefore)) : null,
      api: countsSince(),
    };
  } catch (error) {
    throw new Error(`${mode} pair ${pair}: ${error.message}\n${web.recent.join("\n")}`, { cause: error });
  } finally {
    agent.destroy();
    await web.stop();
    activeWeb = undefined;
  }
}

async function main() {
  await access(SERVER);
  api.listen(API_PORT, HOST);
  await once(api, "listening");
  try {
    const report = { coverage: [], memory: [] };
    if (!values["memory-only"]) {
      const disabled = await runCoverage("disabled");
      const enabled = await runCoverage("enabled");
      const output = (row) => Object.fromEntries(Object.entries(row.checks).map(([name, check]) => [name, {
        status: check.status, marker: check.marker, title: check.title, contentSha: check.contentSha,
        contentType: check.contentType, bytes: check.bytes,
      }]));
      assert.deepEqual(output(enabled), output(disabled), "coverage output changed when diagnostics were enabled");
      assert.deepEqual(enabled.api, disabled.api, "upstream counts changed when diagnostics were enabled");
      report.coverage = [disabled, enabled];
    }
    if (!values["coverage-only"]) {
      for (let pair = 1; pair <= pairs; pair++) {
        const order = pair % 2 ? ["disabled", "enabled"] : ["enabled", "disabled"];
        for (const mode of order) {
          if (!values.json) console.error(`Memory pair ${pair}/${pairs}: ${mode}`);
          report.memory.push(await runMemory(mode, pair));
        }
      }
    }
    console.log(JSON.stringify(report, null, 2));
  } finally {
    api.closeAllConnections();
    await new Promise((resolve) => api.close(resolve));
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}

try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
