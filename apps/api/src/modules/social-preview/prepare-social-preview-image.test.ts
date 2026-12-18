import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import sharp from "sharp";

import {
  prepareSocialPreviewImage,
  type PrepareSocialPreviewImageDeps,
  type SocialPreviewDerivative,
} from "./prepare-social-preview-image.js";

const BASE = "https://media.example.test/public-media";
const SOURCE = `${BASE}/initiatives/cover.jpg`;

function raster(width: number, height: number, background = "#d02030") {
  return sharp({ create: { width, height, channels: 3, background } });
}

function response(data: Buffer, mimeType = "image/jpeg"): Response {
  return new Response(new Uint8Array(data), {
    headers: { "content-type": mimeType, "content-length": String(data.length) },
  });
}

function boundary(data?: Response | (() => Response)): {
  deps: PrepareSocialPreviewImageDeps;
  calls: { reads: string[]; heads: string[]; puts: string[] };
  objects: Map<string, SocialPreviewDerivative>;
} {
  const calls = { reads: [] as string[], heads: [] as string[], puts: [] as string[] };
  const objects = new Map<string, SocialPreviewDerivative>();
  const deps: PrepareSocialPreviewImageDeps = {
    publicBaseUrl: " https://MEDIA.EXAMPLE.TEST/public-media/// ",
    async fetchSource(url, init) {
      assert.equal(init?.credentials, "omit");
      assert.equal(init?.redirect, "manual");
      assert.ok(init?.signal);
      if (init?.method === "HEAD") {
        const key = String(url).slice(BASE.length + 1);
        const object = objects.get(key);
        assert.ok(object, "verify only after storing");
        return new Response(null, { headers: {
          "content-type": "image/jpeg", "content-length": String(object.body.length),
        } });
      }
      calls.reads.push(String(url));
      assert.ok(data, "unexpected fetch");
      return typeof data === "function" ? data() : data;
    },
    storage: {
      async exists(object) {
        calls.heads.push(object.key);
        return objects.has(object.key);
      },
      async putIfAbsent(object) {
        calls.puts.push(object.key);
        if (objects.has(object.key)) return "existing";
        objects.set(object.key, object);
        return "created";
      },
    },
  };
  return { deps, calls, objects };
}

test("reuses decoded, compatible JPEG and PNG originals without touching storage", async () => {
  for (const [width, height, mimeType] of [
    [1200, 630, "image/jpeg"],
    [1300, 650, "image/png"],
  ] as const) {
    const encoder = raster(width, height);
    const body = await (mimeType === "image/jpeg" ? encoder.jpeg() : encoder.png()).toBuffer();
    const source = `${BASE}/initiatives/cover.${mimeType === "image/jpeg" ? "jpg" : "png"}`;
    const { deps, calls } = boundary(() => response(body, mimeType));
    assert.deepEqual(await prepareSocialPreviewImage(source, { apply: false, deps }), {
      kind: "reuse", byteLength: body.length, additionalStorageBytes: 0, image: null,
    });
    assert.deepEqual(await prepareSocialPreviewImage(source, { apply: true, deps }), {
      kind: "reuse", byteLength: body.length, additionalStorageBytes: 0,
      image: { url: source, width, height, mimeType },
    });
    assert.deepEqual(calls, { reads: [source, source], heads: [], puts: [] });
  }
});

test("dry-run estimates exact bytes; WebP recovery covers produce one content-addressed contained JPEG", async () => {
  const original = await raster(400, 400).webp().toBuffer();
  const source = `${BASE}/initiatives/historical-recovery/cover.webp`;
  const { deps, calls, objects } = boundary(() => response(original, "image/webp"));

  const dry = await prepareSocialPreviewImage(source, { apply: false, deps });
  assert.equal(dry.kind, "derivative");
  assert.equal(dry.storageStatus, "planned");
  assert.equal(dry.image, null);
  assert.equal(dry.additionalStorageBytes, dry.byteLength);
  assert.equal(objects.size, 0);
  assert.deepEqual(calls.puts, []);
  assert.deepEqual(calls.heads, [dry.storageKey]);

  const created = await prepareSocialPreviewImage(source, { apply: true, deps });
  assert.equal(created.kind, "derivative");
  assert.equal(created.storageStatus, "created");
  assert.equal(created.storageKey, dry.storageKey);
  assert.deepEqual(created.image, {
    url: `${BASE}/${created.storageKey}`, width: 1200, height: 630, mimeType: "image/jpeg",
  });

  const encoded = objects.get(created.storageKey)?.body;
  assert.ok(encoded);
  const sha256 = createHash("sha256").update(encoded).digest("hex");
  assert.equal(created.storageKey, `initiatives/social-previews/v1/${sha256}.jpg`);
  assert.equal(created.byteLength, encoded.length);
  assert.equal(dry.byteLength, encoded.length);
  const { data, info } = await sharp(encoded).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [1200, 630]);
  // The square is not cropped or stretched: it occupies a centered 630x630
  // region, with the pale matte in the remaining columns.
  assert.ok(data[(315 * 1200 + 100) * 3 + 1]! > 220);
  assert.ok(data[(315 * 1200 + 300) * 3 + 1]! < 70);
  assert.ok(data[(315 * 1200 + 900) * 3 + 1]! < 70);
  assert.ok(data[(315 * 1200 + 1100) * 3 + 1]! > 220);

  const sameBytesFromAnotherKey = await prepareSocialPreviewImage(
    `${BASE}/initiatives/another.webp`, { apply: true, deps },
  );
  assert.equal(sameBytesFromAnotherKey.kind, "derivative");
  assert.equal(sameBytesFromAnotherKey.storageStatus, "existing");
  assert.equal(sameBytesFromAnotherKey.additionalStorageBytes, 0);
  assert.equal(sameBytesFromAnotherKey.storageKey, created.storageKey);
  assert.equal(objects.size, 1);
  const dryAgain = await prepareSocialPreviewImage(source, { apply: false, deps });
  assert.equal(dryAgain.kind, "derivative");
  assert.equal(dryAgain.storageStatus, "existing");
  assert.equal(dryAgain.additionalStorageBytes, 0);
});

test("rotates EXIF pixels, strips metadata, and flattens transparency", async () => {
  const blue = await raster(300, 300, "#1515ef").png().toBuffer();
  const rotated = await raster(300, 600, "#ef1515")
    .composite([{ input: blue, left: 0, top: 300 }])
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
  const { deps, objects } = boundary(response(rotated));
  const result = await prepareSocialPreviewImage(SOURCE, { apply: true, deps });
  assert.equal(result.kind, "derivative");
  const encoded = objects.get(result.storageKey)?.body;
  assert.ok(encoded);
  const metadata = await sharp(encoded).metadata();
  assert.equal(metadata.format, "jpeg");
  assert.equal(metadata.exif, undefined);
  assert.equal(metadata.orientation, undefined);
  const { data } = await sharp(encoded).raw().toBuffer({ resolveWithObject: true });
  const left = (315 * 1200 + 300) * 3;
  const right = (315 * 1200 + 900) * 3;
  assert.ok(data[left + 2]! > 200 && data[left]! < 60, "clockwise left is blue");
  assert.ok(data[right]! > 200 && data[right + 2]! < 60, "clockwise right is red");

  const transparent = await sharp({
    create: { width: 32, height: 64, channels: 4, background: "#ff000000" },
  }).png().toBuffer();
  const alpha = boundary(response(transparent, "image/png"));
  const flattened = await prepareSocialPreviewImage(`${BASE}/initiatives/alpha.png`, {
    apply: true, deps: alpha.deps,
  });
  assert.equal(flattened.kind, "derivative");
  const flattenedBody = alpha.objects.get(flattened.storageKey)?.body;
  assert.ok(flattenedBody);
  const flat = await sharp(flattenedBody).raw().toBuffer({ resolveWithObject: true });
  assert.equal(flat.info.channels, 3);
  assert.ok(flat.data[(315 * 1200 + 600) * 3]! > 220, "transparent center uses pale matte");
});

test("rejects URLs outside the exact managed HTTPS initiative image path before network access", async () => {
  const { deps, calls } = boundary();
  for (const source of [
    "/public-media/initiatives/cover.jpg",
    "//media.example.test/public-media/initiatives/cover.jpg",
    SOURCE.replace("https:", "http:"),
    SOURCE.replace("media.example.test", "other.example.test"),
    SOURCE.replace("media.example.test", "media.example.test.other.example"),
    SOURCE.replace("media.example.test", "media.example.test:440"),
    SOURCE.replace("media.example.test", "name:secret@media.example.test"),
    SOURCE.replace("media.example.test", "@media.example.test"),
    `${SOURCE}?v=1`,
    `${SOURCE}?`,
    `${SOURCE}#fragment`,
    `${BASE}2/initiatives/cover.jpg`,
    `${BASE}/avatars/cover.jpg`,
    `${BASE}/initiatives/../initiatives/cover.jpg`,
    `${BASE}/initiatives/%2e%2e/initiatives/cover.jpg`,
    `${BASE}/initiatives/path%2fcover.jpg`,
    `${BASE}/initiatives//cover.jpg`,
    `${BASE}/initiatives/cover.mp4`,
  ]) {
    const result = await prepareSocialPreviewImage(source, { apply: true, deps });
    assert.deepEqual(result, {
      kind: "fallback", reason: "unmanaged-source",
      byteLength: 0, additionalStorageBytes: 0, image: null,
    }, source);
  }
  assert.deepEqual(calls, { reads: [], heads: [], puts: [] });
});

test("falls back on redirects, corrupt or unsupported bytes, and source size/pixel limits", async () => {
  const compatible = await raster(1200, 630).jpeg().toBuffer();
  const oversizedCanvas = await raster(5000, 4200).jpeg().toBuffer();
  let cancelled = false;
  const oversizedStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(4 * 1024 * 1024));
      controller.enqueue(new Uint8Array(2 * 1024 * 1024));
    },
    cancel() { cancelled = true; },
  });
  for (const [object, reason] of [
    [Response.redirect("https://elsewhere.example.test/cover.jpg"), "source-unavailable"],
    [new Response("", { status: 404 }), "source-unavailable"],
    [new Response("", { status: 503 }), "source-request-failed"],
    [response(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")), "unsupported-image"],
    [response(compatible.subarray(0, Math.floor(compatible.length * 0.8))), "invalid-image"],
    [response(oversizedCanvas), "image-too-large"],
    [new Response("", { headers: { "content-length": "6000000" } }), "source-too-large"],
    [new Response(oversizedStream), "source-too-large"],
  ] as const) {
    const { deps, calls } = boundary(object);
    const result = await prepareSocialPreviewImage(SOURCE, { apply: true, deps });
    assert.equal(result.kind, "fallback");
    assert.equal(result.reason, reason);
    assert.deepEqual(calls.puts, []);
  }
  assert.equal(cancelled, true);
});

test("an image with an incorrect public content type is encoded rather than reused", async () => {
  const body = await raster(1200, 630).jpeg().toBuffer();
  const { deps } = boundary(response(body, "application/octet-stream"));
  const result = await prepareSocialPreviewImage(SOURCE, { apply: true, deps });
  assert.equal(result.kind, "derivative");
  assert.equal(result.image?.mimeType, "image/jpeg");
});

test("keeps a derivative out of metadata until the anonymous public delivery URL is ready", async () => {
  const body = await raster(400, 400).jpeg().toBuffer();
  const { deps, objects } = boundary(() => response(body));
  const fetchPublic = deps.fetchSource;
  for (const unavailable of [
    () => new Response(null, { status: 404 }),
    () => Response.redirect("https://elsewhere.example.test/cover.jpg"),
    () => new Response(null, { headers: { "content-type": "image/webp" } }),
    () => new Response(null, { headers: { "content-type": "image/jpeg", "content-length": "1" } }),
  ]) {
    deps.fetchSource = (url, init) => init?.method === "HEAD"
      ? Promise.resolve(unavailable()) : fetchPublic(url, init);
    const result = await prepareSocialPreviewImage(SOURCE, { apply: true, deps });
    assert.equal(result.kind, "fallback");
    assert.equal(result.reason, "public-derivative-unavailable");
    assert.equal(result.image, null);
    assert.equal(objects.size, 1);
  }
  deps.fetchSource = fetchPublic;
  const recovered = await prepareSocialPreviewImage(SOURCE, { apply: true, deps });
  assert.equal(recovered.kind, "derivative");
  assert.equal(recovered.storageStatus, "existing");
  assert.equal(recovered.additionalStorageBytes, 0);
  assert.ok(recovered.image);
});

test("aborts stalled reads and does not expose a failed derivative", async () => {
  const { deps, calls } = boundary();
  let seenSignal: AbortSignal | undefined;
  deps.timeoutMs = 10;
  deps.fetchSource = async (_url, init) => {
    assert.ok(init?.signal);
    seenSignal = init.signal;
    await new Promise<void>((_resolve, reject) => {
      init.signal!.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
    });
    throw new Error("unexpected completion");
  };
  const timedOut = await prepareSocialPreviewImage(SOURCE, { apply: true, deps });
  assert.equal(timedOut.kind, "fallback");
  assert.equal(timedOut.reason, "deadline-exceeded");
  assert.equal(seenSignal?.aborted, true);
  assert.deepEqual(calls.puts, []);

  const body = await raster(400, 400).jpeg().toBuffer();
  const failing = boundary(response(body)).deps;
  failing.storage.putIfAbsent = async () => { throw new Error("storage failure"); };
  assert.deepEqual(await prepareSocialPreviewImage(SOURCE, { apply: true, deps: failing }), {
    kind: "fallback", reason: "storage-unavailable",
    byteLength: 0, additionalStorageBytes: 0, image: null,
  });
});

test("uses conditional R2 puts and verifies metadata on a precondition failure", async (t) => {
  const env = {
    R2_PUBLIC_BASE_URL: BASE,
    R2_ACCOUNT_ID: "unused-account",
    R2_ACCESS_KEY_ID: "unused-access",
    R2_SECRET_ACCESS_KEY: "unused-secret",
    R2_BUCKET: "unused-bucket",
  };
  for (const [key, value] of Object.entries(env)) {
    const original = process.env[key];
    t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
    process.env[key] = value;
  }
  const original = await raster(400, 400).jpeg().toBuffer();
  t.mock.method(globalThis, "fetch", async (_input: unknown, init?: RequestInit) =>
    init?.method === "HEAD"
      ? new Response(null, { headers: { "content-type": "image/jpeg" } })
      : response(original));
  const puts: PutObjectCommand[] = [];
  const heads: HeadObjectCommand[] = [];
  let metadataMatches = true;
  t.mock.method(S3Client.prototype, "send", async (command: PutObjectCommand | HeadObjectCommand) => {
    if (command instanceof PutObjectCommand) {
      puts.push(command);
      const code = puts.length === 1 ? 409 : 412;
      throw { $metadata: { httpStatusCode: code } };
    }
    heads.push(command);
    const { Body, ContentType, Metadata } = puts[0]!.input;
    return {
      ContentLength: (Body as Buffer).length,
      ContentType,
      Metadata: metadataMatches ? Metadata : undefined,
    };
  });

  const result = await prepareSocialPreviewImage(SOURCE, { apply: true });
  assert.equal(result.kind, "derivative");
  assert.equal(result.storageStatus, "existing");
  assert.equal(result.additionalStorageBytes, 0);
  assert.equal(puts.length, 2);
  for (const command of puts) {
    assert.equal(command.input.Key, result.storageKey);
    assert.equal(command.input.IfNoneMatch, "*");
    assert.equal(command.input.ContentType, "image/jpeg");
    assert.equal(command.input.Bucket, env.R2_BUCKET);
  }
  assert.deepEqual(heads.map((command) => command.input.Key), [result.storageKey]);
  metadataMatches = false;
  const mismatch = await prepareSocialPreviewImage(SOURCE, { apply: true });
  assert.equal(mismatch.kind, "fallback");
  assert.equal(mismatch.reason, "storage-unavailable");
});
