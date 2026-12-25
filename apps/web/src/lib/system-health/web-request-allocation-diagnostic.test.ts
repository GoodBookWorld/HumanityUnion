import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, get } from "node:http";
import { afterEach, test } from "node:test";

import {
  beginWebAllocation, beginWebApiAllocation, beginWebHttpAllocation,
  endWebAllocation, isWebAllocationDiagnosticsActive, noteWebAllocationBody,
  noteWebAllocationParse, noteWebAllocationResponse, readWebAllocationJson,
  startWebAllocationDiagnostics, stopWebAllocationDiagnostics,
  takeWebAllocationDiagnosticSample, WEB_ALLOCATION_MAX_CODE_UNITS,
  WEB_ALLOCATION_MAX_LOG_BYTES, WEB_ALLOCATION_MAX_TIMINGS,
} from "./web-request-allocation-diagnostic";
import { apiRequest } from "../api-client";
import { startNodeWebAllocationDiagnostics } from "./web-request-allocation-node";
import {
  resetWebMemorySamplerForTests, startWebMemorySampler,
} from "./web-memory-sampler";

type Summary = {
  timingSlots: number;
  omitted: number;
  localeStarts: Record<string, number>;
  rows: Record<string, Record<string, number | number[]>>;
};
const base = Date.parse("2030-01-01T00:00:00.000Z");
const expiry = new Date(base + 240_000).toISOString();
function clock() {
  let time = 0;
  return {
    time: () => time,
    now: () => base + time,
    monotonic: () => time,
    advance: (delta: number) => { time += delta; },
  };
}
function sample(): Summary {
  const result = takeWebAllocationDiagnosticSample();
  assert.ok(result);
  return result as Summary;
}
afterEach(() => {
  stopWebAllocationDiagnostics();
  resetWebMemorySamplerForTests();
});

test("unset, expired, timezone offsets, and normalized impossible dates allocate no probe state", async () => {
  const c = clock();
  for (const setting of [undefined, "", "garbage", "2030-02-31T00:00:00Z",
    "2030-01-01T01:04:00+01:00", "2030-01-01T00:00:00Z", "2029-12-31T23:59:59Z"]) {
    assert.equal(startWebAllocationDiagnostics(setting, c), false);
    assert.equal(beginWebAllocation("catalog"), 0);
    assert.equal(beginWebApiAllocation("/api/v1/public/blog/example"), 0);
    assert.equal(takeWebAllocationDiagnosticSample(), undefined);
  }
  const res = new Response('{"localized":"ї"}');
  assert.deepEqual(await readWebAllocationJson(res, 0), { localized: "ї" });
});

test("expiry detaches once during active work; a restart at the same expiry stays off", async () => {
  const c = clock();
  let detaches = 0;
  assert.equal(startWebAllocationDiagnostics(expiry, { ...c, detach: () => { detaches++; } }), true);
  assert.equal(startWebAllocationDiagnostics(expiry, c), false);
  const handle = beginWebAllocation("catalog");
  assert.equal(sample().timingSlots, 1);
  const response = new Response("null");
  c.advance(240_000);
  noteWebAllocationResponse(handle, response);
  assert.equal(detaches, 1);
  assert.equal(beginWebAllocation("catalog"), 0);
  assert.equal(await readWebAllocationJson(response, handle), null);
  endWebAllocation(handle);
  assert.equal(takeWebAllocationDiagnosticSample(), undefined);
  assert.equal(startWebAllocationDiagnostics(expiry, c), false);
  assert.equal(detaches, 1);
});

test("allocates at most 256 detailed timings, with live counts carried across sample resets", () => {
  const c = clock();
  startWebAllocationDiagnostics(expiry, c);
  const handles = Array.from({ length: 270 }, () => beginWebAllocation("ct", "fr"));
  const first = sample();
  assert.equal(first.timingSlots, WEB_ALLOCATION_MAX_TIMINGS);
  assert.equal(handles.filter((id) => id > 0).length, WEB_ALLOCATION_MAX_TIMINGS);
  assert.deepEqual(first.rows["out:ct"], { started: 270, finished: 0, aborted: 0, active: 270, peak: 270, timingSkipped: 14 });
  assert.deepEqual(first.localeStarts, { fr: 270 });
  c.advance(32);
  for (const id of handles.slice(0, 100)) endWebAllocation(id);
  const second = sample();
  assert.equal(second.rows["out:ct"]?.active, 170);
  assert.equal(second.rows["out:ct"]?.peak, 270);
  assert.deepEqual(second.rows["out:ct"]?.elapsedTenthMs, [100, 32_000, 320]);
  const old = handles[0]!;
  const fresh = beginWebAllocation("initiative");
  endWebAllocation(old); // Stale detailed ticket cannot close a different operation.
  assert.equal(sample().rows["out:initiative"]?.active, 1);
  endWebAllocation(fresh);
  for (const id of handles.slice(100)) endWebAllocation(id, true);
  assert.equal(sample().timingSlots, 0);
  assert.deepEqual(sample().rows, {});
});

test("UTF-8 samples use existing text, bounded by code units and the rolling window", () => {
  const c = clock();
  startWebAllocationDiagnostics(expiry, c);
  function body(text: string) {
    const handle = beginWebAllocation("plp");
    c.advance(2);
    noteWebAllocationResponse(handle, new Response(null, { headers: { "content-length": "123" } }));
    c.advance(3);
    noteWebAllocationBody(handle, text);
    c.advance(1);
    noteWebAllocationParse(handle);
    endWebAllocation(handle);
  }
  for (let i = 0; i < 16; i++) body('{"text":"ї🙂"}');
  body("a".repeat(WEB_ALLOCATION_MAX_CODE_UNITS + 1));
  body("{}");
  const initial = sample().rows["out:plp"];
  assert.deepEqual(initial?.decodedBytes, [16, 16 * Buffer.byteLength('{"text":"ї🙂"}'), Buffer.byteLength('{"text":"ї🙂"}')]);
  assert.deepEqual(initial?.declaredBytes, [18, 18 * 123, 123]);
  assert.deepEqual(initial?.fetchTenthMs, [18, 360, 20]);
  assert.deepEqual(initial?.bodyTenthMs, [18, 540, 30]);
  assert.deepEqual(initial?.parseTenthMs, [18, 180, 10]);
  assert.equal(initial?.bytesSkipped, 2);
  c.advance(29_850);
  body("still within rolling budget");
  assert.equal(sample().rows["out:plp"]?.bytesSkipped, 1);
  c.advance(200);
  body("bytes again");
  assert.deepEqual(sample().rows["out:plp"]?.decodedBytes, [1, 11, 11]);
});

test("Response.json preserves native success/failure and does not infer a body size or parse duration", async () => {
  const c = clock();
  startWebAllocationDiagnostics(expiry, c);
  const body = new Response("{bad}", { status: 502 });
  body.text = async () => { assert.fail("extra text read"); };
  body.clone = () => { assert.fail("extra clone"); };
  const id = beginWebAllocation("evidence");
  noteWebAllocationResponse(id, body);
  const work = readWebAllocationJson(body, id);
  c.advance(50);
  await assert.rejects(work, SyntaxError);
  endWebAllocation(id);
  const row = sample().rows["out:evidence"];
  assert.deepEqual(row?.jsonTenthMs, [1, 500, 500]);
  assert.deepEqual(row?.status1xxTo5xx, [0, 0, 0, 0, 1]);
  assert.equal(row?.decodedBytes, undefined);
  assert.equal(row?.parseTenthMs, undefined);
  assert.equal(row?.bytesSkipped, 1);
  assert.equal(row?.active, 0);
});

test("logs fixed buckets only, including overflow and max-size protection", () => {
  const c = clock();
  startWebAllocationDiagnostics(expiry, c);
  const secret = "sensitive-private-value";
  assert.equal(beginWebApiAllocation(`/api/v1/admin/private/${secret}`), 0);
  assert.equal(beginWebApiAllocation(`/api/v1/public/blog/${secret}`, "POST"), 0);
  const handles = [
    beginWebApiAllocation(`/api/v1/public/blog/${secret}?locale=FR&x=${secret}`),
    beginWebApiAllocation(`/api/v1/public/initiatives/${secret}`),
    beginWebApiAllocation("/api/v1/public/media-plp/resolve", "POST"),
    beginWebApiAllocation(`/api/v1/translations/resolve/blog/${secret}?language=${secret}`),
    beginWebHttpAllocation(`/uk/initiatives/public/${secret}/election?_rsc=${secret}`, "prefetch"),
  ];
  for (const id of handles) {
    c.advance(6);
    endWebAllocation(id, false, 200, "999999999999999");
  }
  const result = sample();
  assert.deepEqual(Object.keys(result.rows), ["in:election-prefetch", "out:ct", "out:plp", "out:blog", "out:initiative"]);
  assert.deepEqual(result.localeStarts, { fr: 1, uk: 1 });
  assert.equal(JSON.stringify(result).includes(secret), false);

  for (const kind of ["html", "rsc", "prefetch"] as const) {
    for (const path of ["/", "/blog/post", "/initiatives/public/example", "/initiatives/public/example/election"]) {
      const id = beginWebHttpAllocation(path, kind);
      c.advance(10);
      endWebAllocation(id, false, 200, "999999999999999");
    }
  }
  for (const family of ["catalog", "evidence", "ct", "plp", "blog", "initiative", "seo-override", "legal", "registry", "brand", "other-api"] as const) {
    for (let n = 0; n < 10; n++) {
      const id = beginWebAllocation(family);
      noteWebAllocationResponse(id, new Response(null, { headers: { "content-length": "999999999999999" } }));
      noteWebAllocationBody(id, "payload");
      c.advance(1000);
      noteWebAllocationParse(id);
      endWebAllocation(id);
    }
  }
  const bounded = sample();
  assert.ok(Buffer.byteLength(JSON.stringify({ allocationDiagnostics: bounded }), "utf8") <= WEB_ALLOCATION_MAX_LOG_BYTES);
  assert.ok(bounded.omitted > 0);
  assert.equal(bounded.timingSlots, 0);
});

test("existing sampler emits the bounded probe only when enabled", () => {
  const lines: string[] = [];
  startWebMemorySampler({ setIntervalFn: () => ({}), clearIntervalFn: () => {}, writeLine: (line) => lines.push(line) });
  assert.equal(JSON.parse(lines[0]!).allocationDiagnostics, undefined);
  resetWebMemorySamplerForTests();
  startWebAllocationDiagnostics(expiry, clock());
  const active = beginWebAllocation("catalog", "zh-Hant");
  startWebMemorySampler({ setIntervalFn: () => ({}), clearIntervalFn: () => {}, writeLine: (line) => lines.push(line) });
  assert.equal(JSON.parse(lines[1]!).allocationDiagnostics.rows["out:catalog"].active, 1);
  endWebAllocation(active);
});

test("api-client failures clear in-flight state and do not duplicate the upstream request", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  startWebAllocationDiagnostics(expiry, clock());
  try {
    globalThis.fetch = async () => {
      calls++;
      throw new TypeError("provider unavailable");
    };
    await assert.rejects(apiRequest("/api/v1/public/blog/example"), /temporarily unavailable/);
    assert.equal(calls, 1);
    const failed = sample().rows["out:blog"];
    assert.equal(failed?.active, 0);
    assert.equal(failed?.finished, 1);

    calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return new Response("{bad", { status: 200, headers: { "content-type": "application/json" } });
    };
    await assert.rejects(apiRequest("/api/v1/public/initiatives/example"), /unexpected response/);
    assert.equal(calls, 1);
    const rejected = sample().rows["out:initiative"];
    assert.equal(rejected?.active, 0);
    assert.equal(rejected?.finished, 1);
    assert.equal(typeof rejected?.parseTenthMs?.[0], "number");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Node HTTP diagnostics observe finished, aborted, and streaming lifecycles without changing output", async () => {
  const secret = "sensitive-private-value";
  startNodeWebAllocationDiagnostics(new Date(Date.now() + 60_000).toISOString());
  assert.equal(isWebAllocationDiagnosticsActive(), true);
  let streamClosed!: () => void;
  const didClose = new Promise<void>((resolve) => { streamClosed = resolve; });
  const server = createServer((request, response) => {
    if (request.url?.includes("/election")) {
      response.on("close", streamClosed);
      response.write("chunk"); // No Content-Length; this stream is intentionally aborted.
    } else {
      response.setHeader("content-length", 2);
      response.end("ok");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const root = `http://127.0.0.1:${address.port}`;
    await new Promise<void>((resolve, reject) => {
      get(`${root}/blog/${secret}`, { headers: { rsc: "1", cookie: `private=${secret}` } }, (res) => {
        res.setEncoding("utf8");
        res.once("data", (chunk) => assert.equal(chunk, "ok"));
        res.once("end", resolve);
      }).once("error", reject);
    });
    const streamed = get(`${root}/uk/initiatives/public/${secret}/election`, {
      headers: { "next-router-prefetch": "1" },
    });
    const [response] = await once(streamed, "response");
    assert.equal(response.statusCode, 200);
    const during = sample();
    assert.equal(during.rows["in:election-prefetch"]?.active, 1);
    assert.deepEqual(during.rows["in:blog-rsc"]?.declaredBytes, [1, 2, 2]);
    streamed.destroy();
    await didClose;
    const after = sample();
    assert.equal(after.rows["in:election-prefetch"]?.aborted, 1);
    assert.equal(after.rows["in:election-prefetch"]?.active, 0);
    assert.equal(after.rows["in:election-prefetch"]?.declaredBytes, undefined);
    assert.equal(JSON.stringify(after).includes(secret), false);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
