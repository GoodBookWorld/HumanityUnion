/**
 * HU-MEM-16D.1 — local production standalone A/B fixture, no build or installs.
 *
 * From the repo root, after building with NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:39761:
 *   node apps/web/scripts/benchmark-allocation-diagnostics.mjs
 *   node apps/web/scripts/benchmark-allocation-diagnostics.mjs --help
 *
 * This drives HTTP only: no browser, asset loading, or redirect following. The
 * trusted standalone child gets a clean environment and a loopback-only TCP guard.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { access } from "node:fs/promises";
import { Agent, createServer, request } from "node:http";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { StringDecoder } from "node:string_decoder";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SERVER = fileURLToPath(new URL("../.next/standalone/apps/web/server.js", import.meta.url));
const HOST = "127.0.0.1";
const API_PORT = 39761;
const API_ORIGIN = `http://${HOST}:${API_PORT}`;
const FLAG = "HU_WEB_ALLOCATION_DIAGNOSTICS_UNTIL";
const LOCALE = "ar";
const TITLE = "اتصل بفريق الاختبار";
const BRAND = "HU Benchmark Arabic Brand";
const MIB = 1024 ** 2;
const MEMORY_FIELDS = ["rss", "heapUsed", "heapTotal", "external", "arrayBuffers"];
const MIX = [
  { name: "english-html", path: "/contact", locale: "en", kind: "html" },
  { name: "arabic-html", path: "/ar/contact", locale: LOCALE, kind: "html" },
  { name: "arabic-rsc", path: "/ar/contact?_rsc=hu-benchmark", locale: LOCALE, kind: "rsc" },
  { name: "locale-alias", path: "/ar-eg/contact", kind: "redirect" },
];

const { values } = parseArgs({
  options: {
    port: { type: "string", default: "39762" },
    pairs: { type: "string", default: "2" },
    iterations: { type: "string", default: "30" },
    "skip-periodic": { type: "boolean" },
    "skip-invalid-expired": { type: "boolean" },
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
});

if (values.help) {
  console.log(`HU-MEM-16D.1 — benchmark an existing Next standalone build.
Build WEB with NEXT_PUBLIC_API_BASE_URL=${API_ORIGIN} before running.
The benchmark serves its fixture API on port ${API_PORT} and only contacts loopback.

  --port N                WEB loopback port (default 39762)
  --pairs N               Disabled/enabled pairs, alternating order (default 2)
  --iterations N          Timed serial request mixes per run (default 30; 4 requests per mix)
  --skip-periodic         Skip waiting for a post-workload 30s memory sample
  --skip-invalid-expired   Skip the two boot-only negative flag checks
  --json                  Emit a machine-readable report on stdout`);
  process.exit(0);
}

function positiveInt(value, name, maximum) {
  const parsed = Number(value);
  assert(/^[1-9]\d*$/.test(value) && parsed <= maximum, `${name} must be 1–${maximum}`);
  return parsed;
}

const webPort = positiveInt(values.port, "--port", 65535);
const pairs = positiveInt(values.pairs, "--pairs", 20);
const iterations = positiveInt(values.iterations, "--iterations", 1000);
assert.notEqual(webPort, API_PORT, "--port must differ from the fixed API fixture port");
const webOrigin = `http://${HOST}:${webPort}`;

function language(locale, englishName, nativeName, textDirection, aliases, seoIndexingEnabled) {
  return {
    languageId: `lang-${locale}`, locale, englishName, nativeName, textDirection, aliases,
    seoIndexingEnabled, fallbackLocale: "en", uiTranslationStatus: "ready",
    contentTranslationEnabled: false, pwaPersistedReadingEnabled: false,
    pwaPersistedReadingReady: false,
  };
}

function fixtureData(url) {
  const locale = url.searchParams.get("locale");
  if (url.pathname === "/api/v1/languages" && !url.search) {
    return { languages: [
      language("en", "English", "English", "ltr", ["en-US"], false),
      language(LOCALE, "Arabic", "العربية", "rtl", ["ar-EG"], true),
    ] };
  }
  if (url.pathname === "/api/v1/web-ui-message-packs" && locale === LOCALE) {
    return url.searchParams.get("view") === "evidence"
      ? { locale, topLevelKeyCount: 1 }
      : { locale, messages: { contactPublic: {
        pageTitle: TITLE, intro: "مراسلة {siteName} في الاختبار",
      } } };
  }
  if (url.pathname === "/api/v1/brand-localization" && ["en", LOCALE].includes(locale)) {
    const siteName = locale === LOCALE ? BRAND : "HU Benchmark English Brand";
    return {
      locale, requestedLocale: locale, siteName, shortName: siteName, slogan: "Fixture slogan",
      heroUnityQuote: "Fixture quote", seoSiteName: siteName, seoTitleSuffix: siteName,
      defaultMetaDescription: "Fixture description", openGraphBrandName: siteName,
      source: "published_locale",
    };
  }
  return undefined;
}

let apiCounts = new Map();
let unexpectedApi = new Set();
const api = createServer((req, res) => {
  const url = new URL(req.url, API_ORIGIN);
  url.searchParams.sort();
  const key = `${req.method} ${url.pathname}${url.search}`;
  apiCounts.set(key, (apiCounts.get(key) ?? 0) + 1);
  const data = req.method === "GET" ? fixtureData(url) : undefined;
  if (data === undefined) unexpectedApi.add(key);
  const body = JSON.stringify(data === undefined ? { success: false } : { success: true, data });
  res.writeHead(data === undefined ? 404 : 200, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
});

// Keep the runtime honest even if the build embeds an incorrect API origin.
// The standalone entry point still owns startup, instrumentation and all HTTP work.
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
  const until = {
    enabled: () => new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
    invalid: () => "not-an-iso-utc-date",
    expired: () => "2000-01-01T00:00:00.000Z",
  }[mode]?.();
  const child = spawn(process.execPath, ["--input-type=commonjs", "-e", CHILD_BOOTSTRAP, "--", SERVER], {
    cwd: ROOT,
    env: {
      NODE_ENV: "production", HOSTNAME: HOST, PORT: String(webPort),
      NEXT_PUBLIC_API_BASE_URL: API_ORIGIN, NEXT_PUBLIC_SITE_URL: webOrigin,
      NEXT_TELEMETRY_DISABLED: "1", TZ: "UTC",
      ...(until === undefined ? {} : { [FLAG]: until }),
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
      if (recent.length > 10) recent.shift();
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
      assert(!blocked, "Standalone attempted non-fixture TCP; verify the artifact was built for the local API");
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

async function abortThenRecover(agent) {
  await new Promise((resolve) => {
    const req = request({
      host: HOST, port: webPort, path: "/contact",
      headers: { accept: "text/html", "accept-encoding": "identity", connection: "close" },
    });
    const done = () => resolve();
    req.on("error", done);
    req.on("response", (res) => { res.resume(); req.destroy(); });
    req.end();
    req.destroy();
  });
  const recovered = await makeRequest(agent, MIX[0], false);
  assert.equal(recovered.status, 200, "standalone did not recover after an aborted HTML request");
}

function makeRequest(agent, item, capture) {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const req = request({
      host: HOST, port: webPort, path: item.path, agent,
      headers: {
        accept: item.kind === "rsc" ? "text/x-component" : "text/html",
        "accept-language": "en",
        "accept-encoding": "identity",
        cookie: "hu_lang=en",
        "user-agent": "HU-MEM-16D.1 local benchmark",
        ...(item.kind === "rsc" ? { rsc: "1" } : {}),
      },
    }, (res) => {
      let bytes = 0;
      const chunks = [];
      res.on("data", (chunk) => {
        bytes += chunk.length;
        if (bytes > 16 * MIB) {
          req.destroy(new Error(`${item.name}: response exceeded 16 MiB`));
        } else if (capture) {
          chunks.push(chunk);
        }
      });
      res.on("error", reject);
      res.on("end", () => {
        const ms = performance.now() - start;
        resolve({
          ms, bytes, headers: res.headers, status: res.statusCode,
          body: capture ? Buffer.concat(chunks).toString("utf8") : null,
        });
      });
    });
    req.on("error", reject);
    req.setTimeout(8000, () => req.destroy(new Error(`${item.name}: standalone request timeout`)));
    req.end();
  });
}

function checkHttp(item, response) {
  const { status, headers } = response;
  const location = headers.location ? new URL(headers.location, webOrigin) : null;
  const contentType = headers["content-type"]?.split(";")[0];
  if (item.kind === "redirect") {
    assert.equal(status, 308, item.name);
    assert.equal(location?.href, `${webOrigin}/ar/contact`, item.name);
  } else {
    assert.equal(status, 200, item.name);
    assert.equal(contentType, item.kind === "rsc" ? "text/x-component" : "text/html", item.name);
    assert(response.bytes > 0, `${item.name}: empty response`);
  }
  return {
    status, contentType, location: location?.href,
    cacheControl: headers["cache-control"],
    vary: headers.vary?.split(",").map((part) => part.trim().toLowerCase()).sort(),
    robots: headers["x-robots-tag"],
    setCookie: headers["set-cookie"],
  };
}

function attrs(tag = "") {
  return Object.fromEntries([...tag.matchAll(/([\w:-]+)="([^"]*)"/g)]
    .map(([, key, value]) => [key.toLowerCase(), value]));
}

function projectResponse(item, response) {
  const http = checkHttp(item, response);
  const body = response.body;
  if (item.kind === "redirect") return { http };
  if (item.kind === "rsc") {
    // Flight frame numbers/order are not an application contract. Check the
    // localized values in the completed stream, not byte-for-byte serialization.
    const localized = [TITLE, BRAND].filter((text) => body.includes(text));
    assert.deepEqual(localized, [TITLE, BRAND], item.name);
    return { http, localized };
  }
  const { lang, dir } = attrs(body.match(/<html\b[^>]*>/i)?.[0]);
  assert.equal(lang, item.locale, item.name);
  assert.equal(dir, lang === LOCALE ? "rtl" : "ltr", item.name);
  const head = body.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? "";
  const title = head.match(/<title>([^<]*)<\/title>/i)?.[1];
  const article = body.match(/<article class="contact-page"[\s\S]*?<\/article>/i)?.[0];
  const heading = lang === LOCALE ? TITLE : "Contact";
  assert(title?.includes(heading) && article?.includes(`<h1>${heading}</h1>`), item.name);
  if (lang === LOCALE) assert(article.includes(BRAND), item.name);
  const links = [...head.matchAll(/<link\b[^>]*>/gi)].map(([tag]) => attrs(tag));
  const canonical = links.find((link) => link.rel === "canonical")?.href;
  const alternates = links.filter((link) => link.rel === "alternate" && link.hreflang)
    .map((link) => [link.hreflang, link.href]).sort();
  assert(canonical, `${item.name}: missing canonical`);
  assert.equal(new URL(canonical, webOrigin).pathname, item.path, `${item.name}: canonical`);
  const localizedAlternate = alternates.find(([tag]) => tag === LOCALE)?.[1];
  assert(localizedAlternate, `${item.name}: missing Arabic hreflang`);
  assert.equal(new URL(localizedAlternate, webOrigin).pathname, "/ar/contact", `${item.name}: hreflang`);
  const meta = [...head.matchAll(/<meta\b[^>]*>/gi)].map(([tag]) => attrs(tag))
    .filter(({ name, property }) => /^(description$|robots$|og:|twitter:)/.test(name ?? property ?? ""))
    .map(({ name, property, content }) => [name ?? property, content]).sort();
  assert(meta.some(([key]) => key === "description") && meta.some(([key]) => key === "robots"), item.name);
  // Root JSON-LD is emitted only when NEXT_PUBLIC_SITE_URL was present for the build/runtime.
  const jsonLd = [...body.matchAll(/<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)]
    .map(([, json]) => JSON.parse(json));
  return { http, lang, dir, title, canonical, alternates, meta, jsonLd,
    article: article.replaceAll("<!-- -->", "").replace(/\s+/g, " ") };
}

function readPs(pid) {
  const result = spawnSync("ps", ["-p", String(pid), "-o", "time=", "-o", "rss="], { encoding: "utf8" });
  const [time, rss] = (result.stdout ?? "").trim().split(/\s+/);
  if (result.status !== 0 || !time || !Number.isFinite(Number(rss))) return null;
  const [days, clock] = time.includes("-") ? time.split("-") : ["0", time];
  const seconds = clock.split(":").reduce((total, part) => total * 60 + Number(part), 0);
  if (!Number.isFinite(seconds)) return null;
  return { cpuMs: (Number(days) * 86400 + seconds) * 1000, rss: Number(rss) * 1024 };
}

function countsSince(before = new Map()) {
  return Object.fromEntries([...apiCounts].sort().map(([key, count]) => [key, count - (before.get(key) ?? 0)])
    .filter(([, count]) => count > 0));
}

function logsSince(after, before) {
  return Object.fromEntries(Object.keys(after).map((key) => [key, after[key] - before[key]]));
}

function summarizeMemory(rows) {
  const points = rows.map((row) => {
    const fields = MEMORY_FIELDS.map((key) => {
      assert(Number.isFinite(row[key]) && row[key] >= 0, `Malformed memory sample: ${key}`);
      return [key, row[key]];
    });
    return { reason: row.reason, ...Object.fromEntries(fields) };
  });
  return {
    samples: points.length,
    last: points.at(-1) ?? null,
    peak: points.length ? Object.fromEntries(MEMORY_FIELDS.map((key) =>
      [key, Math.max(...points.map((point) => point[key]))])) : null,
  };
}

function summarizeAllocations(samples) {
  const rows = new Map();
  for (const sample of samples) {
    for (const [family, counts] of Object.entries(sample.allocationDiagnostics?.rows ?? {})) {
      const row = rows.get(family) ?? { started: 0, finished: 0, aborted: 0 };
      for (const key of Object.keys(row)) row[key] += counts[key] ?? 0;
      rows.set(family, row);
    }
  }
  return Object.fromEntries([...rows].sort());
}

function latency(times) {
  const sorted = [...times].sort((a, b) => a - b);
  return {
    n: times.length,
    meanMs: times.reduce((sum, time) => sum + time, 0) / times.length,
    p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
  };
}

let activeWeb;
let interrupted = false;
function interrupt() {
  interrupted = true;
  activeWeb?.child.kill();
}
process.on("SIGINT", interrupt);
process.on("SIGTERM", interrupt);

async function run(mode, pair) {
  assert(!interrupted, "Benchmark interrupted");
  apiCounts = new Map();
  unexpectedApi = new Set();
  const web = startWeb(mode);
  activeWeb = web;
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  const assertSampleMode = (row) => {
    assert.equal(row.pid, web.child.pid, `${mode}: memory sample pid`);
    assert.equal(Object.hasOwn(row, "allocationDiagnostics"), mode === "enabled",
      `${mode}: allocationDiagnostics presence in ${row.reason} memory sample`);
    if (mode === "enabled") {
      assert(row.allocationDiagnostics && typeof row.allocationDiagnostics === "object"
        && !Array.isArray(row.allocationDiagnostics), "Boot allocationDiagnostics must be a record");
    }
  };
  try {
    await waitFor(web, web.isReady, 20_000, "No ready standalone process with a boot memory sample");
    assert.equal(web.samples[0].reason, "interval", `${mode}: initial memory sample`);
    assertSampleMode(web.samples[0]);
    if (!pair) return { mode, bootDiagnostics: Object.hasOwn(web.samples[0], "allocationDiagnostics") };
    const bootMemory = summarizeMemory(web.samples.slice(0, 1));

    // Same untimed warmup, with selected semantic output saved for A/B comparison.
    const checks = {};
    for (let i = 0; i < 2; i++) {
      for (const item of MIX) {
        const output = projectResponse(item, await makeRequest(agent, item, true));
        if (i === 0) checks[item.name] = output;
        else assert.deepEqual(output, checks[item.name], `${mode}: unstable warmup output for ${item.name}`);
      }
    }
    const warmApi = countsSince();
    const apiBefore = new Map(apiCounts);
    const psBefore = readPs(web.child.pid);
    const sampleBefore = web.samples.length;
    const logsBefore = { ...web.logs };
    const times = Object.fromEntries(MIX.map(({ name }) => [name, []]));
    const started = performance.now();
    for (let i = 0; i < iterations; i++) {
      for (const item of MIX) {
        const result = await makeRequest(agent, item, false);
        assert.deepEqual(checkHttp(item, result), checks[item.name].http, `${mode}: timed ${item.name}`);
        times[item.name].push(result.ms);
      }
    }
    const elapsedMs = performance.now() - started;
    const finishedAt = Date.now();
    const timedApi = countsSince(apiBefore);
    const timedSamples = web.samples.slice(sampleBefore);
    const timedLogs = logsSince(web.logs, logsBefore);
    const psAfter = readPs(web.child.pid);
    assert(timedApi["GET /api/v1/languages"] > 0, "WEB did not reach the fixture Language Registry");
    assert(timedApi[`GET /api/v1/web-ui-message-packs?locale=${LOCALE}`] > 0,
      "WEB did not load the fixture Arabic UI catalog");
    assert(timedApi[`GET /api/v1/web-ui-message-packs?locale=${LOCALE}&view=evidence`] > 0,
      "WEB did not load the fixture Arabic SEO eligibility evidence");

    // Verify unchanged application output after the timed work, outside the measurements.
    for (const item of MIX) {
      const output = projectResponse(item, await makeRequest(agent, item, true));
      assert.deepEqual(output, checks[item.name], `${mode}: output changed for ${item.name}`);
    }
    await abortThenRecover(agent);
    const idleAfter = Date.now();
    const idleSample = () => web.samples.find((row) =>
      row.reason === "interval" && Date.parse(row.occurredAt) > Math.max(finishedAt, idleAfter));
    if (!values["skip-periodic"]) {
      await waitFor(web, idleSample, 45_000, "No post-workload interval memory sample");
    }
    web.check();
    web.samples.forEach(assertSampleMode);
    assert.equal(unexpectedApi.size, 0, `Unhandled local fixture calls: ${[...unexpectedApi].join(", ")}`);
    const allocationRows = summarizeAllocations(web.samples);
    if (mode === "enabled" && !values["skip-periodic"]) {
      for (const family of ["in:html", "in:rsc", "out:catalog", "out:evidence"]) {
        assert(allocationRows[family]?.finished > 0, `Enabled probe emitted no completed ${family} observations`);
      }
    }
    return {
      pair, mode, samples: times, latency: latency(Object.values(times).flat()), elapsedMs,
      cpuMs: psBefore && psAfter ? Math.max(0, psAfter.cpuMs - psBefore.cpuMs) : null,
      psRss: psBefore && psAfter ? { before: psBefore.rss, after: psAfter.rss } : null,
      memory: { boot: bootMemory, timed: summarizeMemory(timedSamples),
        postWorkload: summarizeMemory(idleSample() ? [idleSample()] : []) },
      logs: { timed: timedLogs, throughSampling: { ...web.logs } },
      allocationRows, api: { warm: warmApi, timed: timedApi }, checks,
    };
  } catch (error) {
    throw new Error(`${mode}${pair ? ` pair ${pair}` : ""}: ${error.message}`
      + (web.recent.length ? `\nLast WEB log lines:\n${web.recent.join("\n")}` : ""), { cause: error });
  } finally {
    agent.destroy();
    await web.stop();
    activeWeb = undefined;
  }
}

function reportText(report) {
  const ms = (value) => value === null ? "n/a" : value.toFixed(2);
  const mib = (value) => value == null ? "n/a" : (value / MIB).toFixed(2);
  const point = (fields) => MEMORY_FIELDS.map((key) => mib(fields?.[key])).join(" / ");
  console.log("HU-MEM-16D.1 — same standalone artifact, serial loopback HTTP");
  console.log("Memory columns (MiB): rss / heapUsed / heapTotal / external / arrayBuffers");
  for (const run of report.runs) {
    const { mode, pair, latency: stats, memory, logs } = run;
    console.log(`Pair ${pair} ${mode}: ${stats.n} requests, mean ${ms(stats.meanMs)} ms, p95 ${ms(stats.p95Ms)} ms, `
      + `wall ${ms(run.elapsedMs)} ms, WEB CPU ${ms(run.cpuMs)} ms`);
    console.log(`  ps RSS before → after: ${mib(run.psRss?.before)} → ${mib(run.psRss?.after)} MiB`);
    console.log(`  Memory boot: ${point(memory.boot.last)}; timed peak (${memory.timed.samples}): ${point(memory.timed.peak)}; `
      + `post-workload: ${point(memory.postWorkload.last)}`);
    console.log(`  Timed logs: ${logs.timed.lines} lines / ${logs.timed.bytes} B `
      + `(${logs.timed.memoryLines} memory lines / ${logs.timed.memoryBytes} B); `
      + `through sampling: ${logs.throughSampling.lines} lines / ${logs.throughSampling.bytes} B `
      + `(${logs.throughSampling.memoryLines} memory lines / ${logs.throughSampling.memoryBytes} B)`);
    if (mode === "enabled") {
      console.log(`  Probe completions: ${Object.entries(run.allocationRows)
        .map(([family, row]) => `${family} ${row.finished}`).join(", ")}`);
    }
  }
  for (const [name, modes] of Object.entries(report.latency)) {
    const { disabled: d, enabled: e } = modes;
    console.log(`Pooled ${name} mean/p95 ms: ${ms(d.meanMs)}/${ms(d.p95Ms)} → ${ms(e.meanMs)}/${ms(e.p95Ms)} `
      + `(Δ ${ms(e.meanMs - d.meanMs)}/${ms(e.p95Ms - d.p95Ms)})`);
  }
  const count = (entries) => Object.values(entries).reduce((total, n) => total + n, 0);
  console.log(`Parity passed: HTTP, English/Arabic HTML and SEO, localized RSC markers, and each upstream method/path/query `
    + `(${count(report.runs[0].api.warm)} warmup / ${count(report.runs[0].api.timed)} timed API calls per run).`);
  if (report.bootChecks.length) console.log("Invalid and expired values: allocationDiagnostics absent at boot.");
  console.log("Use paired deltas as a local overhead signal, not a significance test. Memory logs are sparse snapshots; "
    + "post-workload is idle after the last check, and no browser or production-provider traffic is covered.");
}

async function main() {
  await access(SERVER).catch(() => {
    throw new Error(`Missing ${SERVER}; first build standalone with NEXT_PUBLIC_API_BASE_URL=${API_ORIGIN}`);
  });
  const apiError = once(api, "error");
  api.listen(API_PORT, HOST);
  const listening = await Promise.race([
    once(api, "listening").then(() => "listening"),
    apiError.then(([error]) => { throw error; }),
  ]);
  assert.equal(listening, "listening");
  try {
    const runs = [];
    for (let pair = 1; pair <= pairs; pair++) {
      const order = pair % 2 ? ["disabled", "enabled"] : ["enabled", "disabled"];
      for (const mode of order) {
        if (!values.json) console.error(`Running pair ${pair}/${pairs}: ${mode}`);
        const result = await run(mode, pair);
        if (runs.length) {
          assert.deepEqual(result.checks, runs[0].checks, `${mode} pair ${pair}: HTTP/SEO/localization parity`);
          assert.deepEqual(result.api, runs[0].api, `${mode} pair ${pair}: upstream API count parity`);
        }
        runs.push(result);
      }
    }
    const bootChecks = [];
    if (!values["skip-invalid-expired"]) {
      for (const mode of ["invalid", "expired"]) bootChecks.push(await run(mode));
    }
    const allTimes = (run) => Object.values(run.samples).flat();
    const perMode = (select) => Object.fromEntries(["disabled", "enabled"].map((mode) =>
      [mode, latency(runs.filter((run) => run.mode === mode).flatMap(select))]));
    const report = { runs, bootChecks, latency: {
      all: perMode(allTimes),
      ...Object.fromEntries(MIX.map(({ name }) => [name, perMode((run) => run.samples[name])])),
    } };
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else reportText(report);
  } finally {
    api.closeAllConnections();
    await new Promise((resolve) => api.close(resolve));
  }
}

try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = interrupted ? 130 : 1;
} finally {
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", interrupt);
}
