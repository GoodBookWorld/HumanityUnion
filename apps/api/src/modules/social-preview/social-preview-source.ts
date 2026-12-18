import { createHash } from "node:crypto";
import { resolveInitiativeCoverMedia, type InitiativeMetadata } from "@hu/types";

/** Match the public cover model, but never treat a video page as an image. */
export function resolveInitiativeSocialPreviewSource(
  metadata: Pick<InitiativeMetadata, "imageUrl" | "coverMedia">,
): string | undefined {
  const cover = resolveInitiativeCoverMedia(metadata);
  if (!cover) return undefined;
  const source = (cover.type === "image" ? cover.url : cover.thumbnailUrl)?.trim();
  if (!source) return undefined;
  const pending = metadata.coverMedia;
  if (pending && pending.verificationStatus !== "approved" &&
      [pending.url.trim(), pending.thumbnailUrl?.trim()].includes(source)) {
    return undefined;
  }
  return source;
}

/** Media keys are immutable; changing a cover changes its lookup immediately. */
export function socialPreviewSourceKey(source: string): string {
  return createHash("sha256").update(`initiative-social-v1\0${source.trim()}`).digest("hex");
}
