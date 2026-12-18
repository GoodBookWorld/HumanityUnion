import { withPetitionQuery } from "../initiative-petition-lifecycle/petition-viewer-selection";

import type { CivicSharePayload } from "./civic-share.types";
import { isCivicSharePayloadPublic } from "./civic-share.types";
import {
  buildFacebookShareUrl,
  buildLinkedInShareUrl,
  buildMailtoShareUrl,
  buildWebShareData,
  buildXShareUrl,
  canUseWebShareApi,
  resolveAbsoluteCivicShareUrl,
} from "./civic-share.urls";

export type CivicShareChannel =
  | "facebook"
  | "x"
  | "linkedin"
  | "email"
  | "instagram"
  | "copy"
  | "native";

export type CivicShareActionResult =
  | { readonly ok: true; readonly channel: CivicShareChannel; readonly detail?: string }
  | { readonly ok: false; readonly channel: CivicShareChannel; readonly reason: string };

function openExternal(url: string): void {
  if (typeof window === "undefined") {
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

export async function copyCivicShareLink(
  payload: CivicSharePayload,
  origin?: string,
): Promise<CivicShareActionResult> {
  if (!isCivicSharePayloadPublic(payload)) {
    return { ok: false, channel: "copy", reason: "Share is only available for public content." };
  }

  return copyCivicShareLinkResolved(resolveAbsoluteCivicShareUrl(payload.url, origin));
}

async function copyCivicShareLinkResolved(absoluteUrl: string): Promise<CivicShareActionResult> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(absoluteUrl);
      return { ok: true, channel: "copy", detail: "Link copied" };
    }
  } catch {
    // fall through
  }

  return { ok: false, channel: "copy", reason: "Copy unavailable" };
}

export async function shareCivicViaNative(
  payload: CivicSharePayload,
  origin?: string,
): Promise<CivicShareActionResult> {
  if (!isCivicSharePayloadPublic(payload)) {
    return { ok: false, channel: "native", reason: "Share is only available for public content." };
  }

  return shareCivicViaNativeResolved(payload, resolveAbsoluteCivicShareUrl(payload.url, origin));
}

async function shareCivicViaNativeResolved(
  payload: CivicSharePayload,
  absoluteUrl: string,
): Promise<CivicShareActionResult> {
  const data = buildWebShareData(payload, absoluteUrl);

  if (!canUseWebShareApi(typeof navigator !== "undefined" ? navigator : null, data)) {
    return { ok: false, channel: "native", reason: "Web Share unavailable" };
  }

  try {
    await navigator.share(data);
    return { ok: true, channel: "native" };
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      return { ok: false, channel: "native", reason: "cancelled" };
    }
    return { ok: false, channel: "native", reason: "Share failed" };
  }
}

export async function shareCivicChannel(
  channel: Exclude<CivicShareChannel, "native">,
  payload: CivicSharePayload,
  origin?: string,
): Promise<CivicShareActionResult> {
  if (!isCivicSharePayloadPublic(payload)) {
    return { ok: false, channel, reason: "Share is only available for public content." };
  }

  const absoluteUrl = resolveAbsoluteCivicShareUrl(payload.url, origin);

  switch (channel) {
    case "facebook":
      openExternal(buildFacebookShareUrl(absoluteUrl));
      return { ok: true, channel };
    case "x":
      openExternal(buildXShareUrl(absoluteUrl, payload.optionalText || payload.title));
      return { ok: true, channel };
    case "linkedin":
      openExternal(buildLinkedInShareUrl(absoluteUrl));
      return { ok: true, channel };
    case "email":
      if (typeof window !== "undefined") {
        window.location.href = buildMailtoShareUrl(payload, absoluteUrl);
      }
      return { ok: true, channel };
    case "instagram": {
      const native = await shareCivicViaNativeResolved(payload, absoluteUrl);
      if (native.ok) {
        return { ok: true, channel: "instagram", detail: "Opened system share" };
      }
      const copied = await copyCivicShareLinkResolved(absoluteUrl);
      if (copied.ok) {
        return {
          ok: true,
          channel: "instagram",
          detail: "Link copied — Instagram cannot be pre-filled from the browser",
        };
      }
      return {
        ok: false,
        channel: "instagram",
        reason: "Instagram is not available in this browser. Copy the link instead.",
      };
    }
    case "copy":
      return copyCivicShareLinkResolved(absoluteUrl);
    default:
      return { ok: false, channel, reason: "Unknown channel" };
  }
}

function initiativeSharePath(initiativeId: string): string {
  return `/initiatives/public/${encodeURIComponent(initiativeId)}`;
}

/** Accept only an SSR self-canonical path for this Initiative. Eligibility is decided by SEO. */
function resolveInitiativeSharePath(localeFreePath: string, canonicalSharePath?: string): string {
  const prefix = canonicalSharePath?.match(/^\/[a-z][a-z0-9-]*(?=\/)/)?.[0];
  return prefix && canonicalSharePath === `${prefix}${localeFreePath}`
    ? canonicalSharePath
    : localeFreePath;
}

export function buildPublicInitiativeSharePayload(input: {
  initiativeId: string;
  title: string;
  image?: string;
  optionalText?: string;
  /** Request-resolved self-canonical path, not the UI locale or current browser URL. */
  canonicalSharePath?: string;
  origin?: string;
}): CivicSharePayload {
  const path = resolveInitiativeSharePath(
    initiativeSharePath(input.initiativeId),
    input.canonicalSharePath,
  );
  return {
    url: resolveAbsoluteCivicShareUrl(path, input.origin),
    title: input.title,
    image: input.image,
    optionalText: input.optionalText,
    contentType: "initiative",
    initiativeId: input.initiativeId,
  };
}

export function buildPublicPetitionSharePayload(input: {
  initiativeId: string;
  petitionId: string;
  title: string;
  image?: string;
  optionalText?: string;
  /** Prefer shareReference.url when available and public. */
  shareUrl?: string | null;
  canonicalSharePath?: string;
  origin?: string;
}): CivicSharePayload {
  const localeFreePath = initiativeSharePath(input.initiativeId);
  const canonicalPath = resolveInitiativeSharePath(localeFreePath, input.canonicalSharePath);
  const reference = input.shareUrl?.trim();
  let deepLink = withPetitionQuery(reference || canonicalPath, input.petitionId);

  if (reference && canonicalPath !== localeFreePath) {
    // Only rebase the Initiative-owned reference, leaving legacy or non-public
    // references to the existing share validation. Keep its origin, query and hash.
    const relativeBase = "https://relative.invalid";
    const url = new URL(deepLink, relativeBase);
    if (url.pathname === localeFreePath) {
      url.pathname = canonicalPath;
      deepLink = url.origin === relativeBase ? `${url.pathname}${url.search}${url.hash}` : url.href;
    }
  }

  return {
    url: resolveAbsoluteCivicShareUrl(deepLink, input.origin),
    title: input.title,
    image: input.image,
    optionalText: input.optionalText,
    contentType: "petition",
    initiativeId: input.initiativeId,
    petitionId: input.petitionId,
  };
}
