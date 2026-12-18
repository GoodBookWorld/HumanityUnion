import { createHash } from "node:crypto";
import type { PublicSocialImage } from "@hu/types";
import type SharpFactory from "sharp";

import { readImageDimensions } from "../media-upload/image-dimensions.js";
import { detectImageSignature } from "../media-upload/image-signature.js";
import { MEDIA_UPLOAD_LIMITS } from "../media-upload/media-upload.validation.js";
import {
  resolveSocialPreviewImageStorage,
  type SocialPreviewImageStorage,
} from "./social-preview-image-r2.js";

export type { SocialPreviewDerivative, SocialPreviewImageStorage } from "./social-preview-image-r2.js";

const WIDTH = 1200;
const HEIGHT = 630;
const MATTE = "#f3f4f6";
const INPUT_BYTES = MEDIA_UPLOAD_LIMITS["initiative-image"];
const INPUT_PIXELS = 20_000_000;
const INPUT_AXIS = 8_000;
const SOCIAL_BYTES = 1024 * 1024;
const REUSE_PIXELS = 4_000_000;
const DEADLINE_MS = 10_000;
const DERIVATIVE_PREFIX = "initiatives/social-previews/v1";

export interface PrepareSocialPreviewImageDeps {
  /** Managed R2 public base, including any public path prefix. */
  publicBaseUrl: string;
  fetchSource: typeof fetch;
  storage: SocialPreviewImageStorage;
  /** May shorten the production upper bound; intended for tests. */
  timeoutMs?: number;
}

export interface PrepareSocialPreviewImageOptions {
  apply: boolean;
  deps?: PrepareSocialPreviewImageDeps;
}

export type SocialPreviewFallbackReason =
  | "unconfigured-media"
  | "unmanaged-source"
  | "source-request-failed"
  | "source-unavailable"
  | "source-too-large"
  | "unsupported-image"
  | "invalid-image"
  | "image-too-large"
  | "processor-unavailable"
  | "storage-unavailable"
  | "public-derivative-unavailable"
  | "deadline-exceeded";

interface ImagePreparation {
  /** Actual bytes of the selected original or encoded derivative, not an estimate. */
  byteLength: number;
  /** Zero for reuse, or exact encoded bytes if the derivative is new. */
  additionalStorageBytes: number;
  /** Only provided on apply. The caller supplies localized alt text separately. */
  image: PublicSocialImage | null;
}

export type SocialPreviewImagePreparationResult =
  | (ImagePreparation & { kind: "reuse" })
  | (ImagePreparation & {
      kind: "derivative";
      storageKey: string;
      storageStatus: "existing" | "planned" | "created";
    })
  | {
      kind: "fallback";
      reason: SocialPreviewFallbackReason;
      byteLength: 0;
      additionalStorageBytes: 0;
      image: null;
    };

function fallback(reason: SocialPreviewFallbackReason): SocialPreviewImagePreparationResult {
  return { kind: "fallback", reason, byteLength: 0, additionalStorageBytes: 0, image: null };
}

function parseManagedHttpsUrl(value: string): URL | null {
  // Managed keys are generated with unescaped ASCII path segments. Reject
  // non-canonical paths before URL can remove dot segments or fold backslashes.
  const raw = /^https:\/\/([^/?#\\\s]+)(\/[A-Za-z0-9._/-]*)?$/i.exec(value.trim());
  if (!raw?.[1] || /[@%]/.test(raw[1])) return null;
  const path = raw[2] ?? "";
  if (/(?:^|\/)\.{1,2}(?:\/|$)/.test(path)) return null;
  try {
    return new URL(raw[0]);
  } catch {
    return null;
  }
}

function resolveManagedSource(source: string, base: URL): { url: string; publicBase: string } | null {
  const url = parseManagedHttpsUrl(source);
  const basePath = base.pathname.replace(/\/+$/, "");
  if (!url || url.origin !== base.origin || !url.pathname.startsWith(`${basePath}/initiatives/`)) {
    return null;
  }
  const key = url.pathname.slice(basePath.length + 1);
  // Includes current upload keys and initiatives/historical-recovery/... .
  // Never fetch video; managed image thumbnails use the same image key rules.
  if (!/^initiatives\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.(?:jpe?g|png|webp)$/i.test(key)) {
    return null;
  }
  return { url: url.href, publicBase: `${base.origin}${basePath}` };
}

async function readSource(
  url: string,
  fetchSource: typeof fetch,
  signal: AbortSignal,
): Promise<
  { buffer: Buffer; mimeType: string } | "source-request-failed" | "source-unavailable" | "source-too-large"
> {
  const response = await fetchSource(url, {
    signal,
    redirect: "manual",
    credentials: "omit",
    headers: { "Accept-Encoding": "identity" },
  });
  const encoding = response.headers.get("content-encoding");
  if (
    response.status !== 200 || response.redirected || (response.url && response.url !== url) ||
    (encoding && encoding !== "identity") || !response.body
  ) {
    void response.body?.cancel().catch(() => undefined);
    if (response.status === 408 || response.status === 429 || response.status >= 500) {
      return "source-request-failed";
    }
    return "source-unavailable";
  }
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null && Number(contentLength) > INPUT_BYTES) {
    void response.body.cancel().catch(() => undefined);
    return "source-too-large";
  }

  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", cancel, { once: true });
  const chunks: Buffer[] = [];
  let length = 0;
  let complete = false;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) {
        complete = true;
        break;
      }
      length += value.byteLength;
      if (length > INPUT_BYTES) return "source-too-large";
      chunks.push(Buffer.from(value));
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    if (!complete) cancel();
    reader.releaseLock();
  }
  if (!length || (contentLength !== null && Number(contentLength) !== length)) {
    return "source-unavailable";
  }
  return {
    buffer: Buffer.concat(chunks, length),
    mimeType: (response.headers.get("content-type")?.split(";")[0] ?? "").trim().toLowerCase(),
  };
}

async function verifyPublicDerivative(
  url: string,
  byteLength: number,
  fetchPublic: typeof fetch,
  signal: AbortSignal,
): Promise<boolean> {
  const response = await fetchPublic(url, {
    method: "HEAD",
    signal,
    redirect: "manual",
    credentials: "omit",
    headers: { "Accept-Encoding": "identity" },
  });
  const contentLength = response.headers.get("content-length");
  return response.status === 200 && !response.redirected && (!response.url || response.url === url) &&
    response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() === "image/jpeg" &&
    (contentLength === null || Number(contentLength) === byteLength);
}

async function prepare(
  source: { url: string; publicBase: string },
  options: PrepareSocialPreviewImageOptions,
  signal: AbortSignal,
  endTime: number,
): Promise<SocialPreviewImagePreparationResult> {
  let raw: Awaited<ReturnType<typeof readSource>>;
  try {
    raw = await readSource(source.url, options.deps?.fetchSource ?? fetch, signal);
  } catch {
    return fallback(signal.aborted ? "deadline-exceeded" : "source-request-failed");
  }
  if (signal.aborted) return fallback("deadline-exceeded");
  if (typeof raw === "string") return fallback(raw);

  const { buffer } = raw;
  const mimeType = detectImageSignature(buffer);
  if (!mimeType || mimeType === "image/gif") return fallback("unsupported-image");
  const dimensions = readImageDimensions(buffer, mimeType);
  if (!dimensions) return fallback("invalid-image");
  if (
    dimensions.width > INPUT_AXIS || dimensions.height > INPUT_AXIS ||
    dimensions.width * dimensions.height > INPUT_PIXELS
  ) {
    return fallback("image-too-large");
  }

  let sharp: typeof SharpFactory;
  try {
    ({ default: sharp } = await import("sharp"));
  } catch {
    return fallback("processor-unavailable");
  }

  let body: Buffer;
  try {
    signal.throwIfAborted();
    const input = sharp(buffer, { failOn: "warning", limitInputPixels: INPUT_PIXELS });
    const metadata = await input.metadata();
    signal.throwIfAborted();
    const { width, height } = metadata;
    if (width !== dimensions.width || height !== dimensions.height) return fallback("invalid-image");

    const seconds = Math.max(1, Math.ceil((endTime - performance.now()) / 1000));
    const ratio = width / height;
    if (
      mimeType !== "image/webp" && raw.mimeType === mimeType &&
      width >= WIDTH && height >= HEIGHT && ratio >= 1.7 && ratio <= 2.1 &&
      width * height <= REUSE_PIXELS && buffer.length <= SOCIAL_BYTES &&
      (metadata.pages ?? 1) === 1 && (metadata.orientation ?? 1) === 1 &&
      !metadata.exif && !metadata.iptc && !metadata.xmp && !metadata.comments?.length
    ) {
      // A valid header isn't proof of a decodable original (e.g. truncated JPEG).
      await input.timeout({ seconds }).raw().toBuffer();
      signal.throwIfAborted();
      return {
        kind: "reuse",
        byteLength: buffer.length,
        additionalStorageBytes: 0,
        image: options.apply ? { url: source.url, width, height, mimeType } : null,
      };
    }

    body = await input
      .timeout({ seconds })
      .autoOrient()
      .flatten({ background: MATTE })
      .resize(WIDTH, HEIGHT, { fit: "contain", background: MATTE })
      .jpeg({ quality: 84 })
      .toBuffer();
    signal.throwIfAborted();
    if (body.length > SOCIAL_BYTES) return fallback("image-too-large");
  } catch {
    return fallback(signal.aborted ? "deadline-exceeded" : "invalid-image");
  }

  const sha256 = createHash("sha256").update(body).digest("hex");
  const storageKey = `${DERIVATIVE_PREFIX}/${sha256}.jpg`;
  try {
    const storage = options.deps?.storage ?? resolveSocialPreviewImageStorage();
    const derivative = { key: storageKey, body, sha256 };
    signal.throwIfAborted();
    const storageStatus = options.apply
      ? await storage.putIfAbsent(derivative, signal)
      : (await storage.exists(derivative, signal)) ? "existing" : "planned";
    signal.throwIfAborted();
    const url = `${source.publicBase}/${storageKey}`;
    if (options.apply) {
      try {
        if (!(await verifyPublicDerivative(url, body.length, options.deps?.fetchSource ?? fetch, signal))) {
          return fallback("public-derivative-unavailable");
        }
      } catch {
        return fallback(signal.aborted ? "deadline-exceeded" : "public-derivative-unavailable");
      }
    }
    return {
      kind: "derivative",
      byteLength: body.length,
      additionalStorageBytes: storageStatus === "existing" ? 0 : body.length,
      storageKey,
      storageStatus,
      image: options.apply
        ? { url, width: WIDTH, height: HEIGHT, mimeType: "image/jpeg" }
        : null,
    };
  } catch {
    return fallback(signal.aborted ? "deadline-exceeded" : "storage-unavailable");
  }
}

/**
 * Prepare one initiative's already-public managed raster. Dry runs read and
 * encode to report exact sizes, but cannot write and never return a descriptor
 * pointing at an unpublished object.
 */
export async function prepareSocialPreviewImage(
  sourceUrl: string,
  options: PrepareSocialPreviewImageOptions,
): Promise<SocialPreviewImagePreparationResult> {
  const configuredBase = options.deps?.publicBaseUrl ?? process.env.R2_PUBLIC_BASE_URL;
  const base = configuredBase ? parseManagedHttpsUrl(configuredBase) : null;
  if (!base) return fallback("unconfigured-media");
  const source = resolveManagedSource(sourceUrl, base);
  if (!source) return fallback("unmanaged-source");

  const controller = new AbortController();
  const timeoutMs = Math.min(DEADLINE_MS, options.deps?.timeoutMs ?? DEADLINE_MS);
  const endTime = performance.now() + timeoutMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<SocialPreviewImagePreparationResult>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(fallback("deadline-exceeded"));
    }, timeoutMs);
  });
  try {
    return await Promise.race([prepare(source, options, controller.signal, endTime), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
