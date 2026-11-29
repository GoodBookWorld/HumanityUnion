import type { WebUiMessagePackRecord, WebUiPublishedCatalogExport } from "@hu/types";

/**
 * Project a stored pack into the published-catalog download.
 * Draft packs and missing packs return null. Fingerprints are copied as stored.
 */
export function projectPublishedWebUiCatalog(
  pack: WebUiMessagePackRecord | null | undefined,
): WebUiPublishedCatalogExport | null {
  if (pack == null || pack.status !== "published") {
    return null;
  }
  const stored = pack.sourceFingerprintsByPath;
  return {
    locale: pack.locale,
    status: "published",
    revision: pack.revision,
    messages: structuredClone(pack.messages),
    sourceFingerprintsByPath: stored == null ? null : structuredClone(stored),
  };
}
