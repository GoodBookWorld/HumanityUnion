import { HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

import { resolveR2MediaStorageConfig } from "../media-upload/r2-media.provider.js";

export interface SocialPreviewDerivative {
  key: string;
  body: Buffer;
  sha256: string;
}

export interface SocialPreviewImageStorage {
  exists(derivative: SocialPreviewDerivative, signal: AbortSignal): Promise<boolean>;
  putIfAbsent(
    derivative: SocialPreviewDerivative,
    signal: AbortSignal,
  ): Promise<"created" | "existing">;
}

function httpStatus(error: unknown): number | undefined {
  return (error as { $metadata?: { httpStatusCode?: number } } | undefined)?.$metadata
    ?.httpStatusCode;
}

let storage: SocialPreviewImageStorage | undefined;

export function resolveSocialPreviewImageStorage(): SocialPreviewImageStorage {
  if (storage) return storage;

  const { accountId, accessKeyId, secretAccessKey, bucket } = resolveR2MediaStorageConfig();
  const client = new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId, secretAccessKey },
  });

  const exists: SocialPreviewImageStorage["exists"] = async (derivative, signal) => {
    try {
      const object = await client.send(
        new HeadObjectCommand({ Bucket: bucket, Key: derivative.key }),
        { abortSignal: signal },
      );
      if (
        object.ContentLength !== derivative.body.length ||
        object.ContentType !== "image/jpeg" ||
        object.Metadata?.sha256 !== derivative.sha256
      ) {
        throw new Error("Existing social preview object has unexpected metadata.");
      }
      return true;
    } catch (error) {
      if (httpStatus(error) === 404) return false;
      throw error;
    }
  };

  storage = {
    exists,
    async putIfAbsent(derivative, signal) {
      for (let attempt = 0; ; attempt += 1) {
        signal.throwIfAborted();
        try {
          await client.send(
            new PutObjectCommand({
              Bucket: bucket,
              Key: derivative.key,
              Body: derivative.body,
              ContentType: "image/jpeg",
              CacheControl: "public, max-age=31536000, immutable",
              Metadata: { sha256: derivative.sha256 },
              IfNoneMatch: "*",
            }),
            { abortSignal: signal },
          );
          return "created";
        } catch (error) {
          const status = httpStatus(error);
          if (status === 412 && (await exists(derivative, signal))) return "existing";
          // A concurrent conditional operation can return 409. Never fall back
          // to an unconditional write, even if the bounded retry also fails.
          if (status !== 409 || attempt > 0) throw error;
        }
      }
    },
  };
  return storage;
}
