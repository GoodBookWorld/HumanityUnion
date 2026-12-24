import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { WebUiDiscoveryBaselineVersion } from "./web-ui-discovery-baseline.js";

export const WEB_UI_DISCOVERY_ARTIFACT_FILENAME = "web-ui-discovery-artifact.json";
export const MAX_WEB_UI_DISCOVERY_CATALOG_LOCALES = 100;
export const MAX_WEB_UI_DISCOVERY_CATALOG_PATHS = 50_000;
const ARTIFACT_SCHEMA = 1;
const MAX_CATALOG_FILE_BYTES = 16 * 1024 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true });

export function isCatalogFingerprint(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

export function isCatalogLocaleKey(locale: string): boolean {
  return /^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/.test(locale);
}

function isPathSegment(value: string): boolean {
  return /^[A-Za-z0-9_-]+$/.test(value) &&
    value !== "prototype" &&
    !Object.hasOwn(Object.prototype, value);
}

export function isCatalogPath(path: string): boolean {
  return path.length <= 512 && path.split(".").every(isPathSegment);
}

function readCatalog(file: string): Record<string, string> {
  const contents = readFileSync(file);
  if (contents.length > MAX_CATALOG_FILE_BYTES) {
    throw new Error("WEB_UI catalog exceeds the artifact size limit.");
  }
  const tree: unknown = JSON.parse(utf8.decode(contents));
  const flat: Record<string, string> = Object.create(null);
  let count = 0;
  const visit = (node: unknown, path: string): void => {
    if (path.length > 512) throw new Error("WEB_UI catalog path exceeds the artifact limit.");
    if (path && typeof node === "string") {
      // `/u` matches a surrogate code point only when it is unpaired. Do not
      // let UTF-8 replace it with a different value before fingerprinting.
      if (/[\uD800-\uDFFF]/u.test(node)) throw new Error("WEB_UI catalog contains invalid Unicode.");
      if (++count > MAX_WEB_UI_DISCOVERY_CATALOG_PATHS) {
        throw new Error("WEB_UI catalog has too many paths.");
      }
      flat[path] = node;
      return;
    }
    if (node === null || typeof node !== "object" || Array.isArray(node)) {
      throw new Error("WEB_UI catalog must be a tree of string leaves.");
    }
    for (const [segment, value] of Object.entries(node)) {
      if (!isPathSegment(segment)) throw new Error("WEB_UI catalog contains an invalid key.");
      visit(value, path ? `${path}.${segment}` : segment);
    }
  };
  visit(tree, "");
  if (count === 0) throw new Error("WEB_UI catalog has no string leaves.");
  return flat;
}

/** Hashes English values and exact target value fingerprints, independent of JSON formatting. */
export function identifyWebUiDiscoveryCatalog(
  englishByPath: WebUiDiscoveryBaselineVersion["englishByPath"],
  targets: WebUiDiscoveryBaselineVersion["targetFingerprintsByLocale"],
): string {
  const paths = Object.keys(englishByPath).sort();
  const hash = createHash("sha256");
  hash.update(JSON.stringify(["web-ui-discovery-catalog", ARTIFACT_SCHEMA, paths]));
  hash.update(JSON.stringify(["en", paths.map((path) => englishByPath[path])]));
  for (const locale of Object.keys(targets).sort()) {
    hash.update(JSON.stringify([locale, paths.map((path) => targets[locale]?.[path])]));
  }
  return hash.digest("hex");
}

export function readWebUiDiscoveryCatalogDirectory(dir: string): WebUiDiscoveryBaselineVersion {
  const files = readdirSync(dir).filter((name) => name.endsWith(".json")).sort();
  if (!files.includes("en.json") || files.length > MAX_WEB_UI_DISCOVERY_CATALOG_LOCALES) {
    throw new Error("WEB_UI artifact has an invalid catalog set.");
  }
  const englishByPath = Object.freeze(readCatalog(join(dir, "en.json")));
  const pathCount = Object.keys(englishByPath).length;
  const targets: Record<string, Readonly<Record<string, string>>> = Object.create(null);
  for (const file of files) {
    if (file === "en.json") continue;
    // Same identity as normalizeLanguageRegistryLocaleKey for valid catalog filename stems.
    const locale = file.slice(0, -".json".length).toLowerCase();
    if (!isCatalogLocaleKey(locale) || locale === "en" || Object.hasOwn(targets, locale)) {
      throw new Error("WEB_UI artifact has an invalid or duplicate locale.");
    }
    const flat = readCatalog(join(dir, file));
    const paths = Object.keys(flat);
    if (paths.length !== pathCount || paths.some((path) => !Object.hasOwn(englishByPath, path))) {
      throw new Error("WEB_UI artifact locale paths do not match English.");
    }
    const fingerprints: Record<string, string> = Object.create(null);
    for (const path of paths) {
      fingerprints[path] = createHash("sha256").update(flat[path]!, "utf8").digest("hex");
    }
    targets[locale] = Object.freeze(fingerprints);
  }
  return Object.freeze({
    catalogIdentity: identifyWebUiDiscoveryCatalog(englishByPath, targets),
    englishByPath,
    targetFingerprintsByLocale: Object.freeze(targets),
  });
}

/** The normal API parity/build script is the only manifest writer. */
export function serializeWebUiDiscoveryArtifact(catalogIdentity: string): string {
  return `${JSON.stringify({ schema: ARTIFACT_SCHEMA, catalogIdentity })}\n`;
}

export type VerifiedWebUiDiscoveryArtifact =
  | { readonly status: "verified"; readonly version: WebUiDiscoveryBaselineVersion }
  | { readonly status: "unregistered" | "unavailable" | "mismatch" };

export function verifyWebUiDiscoveryArtifact(
  manifest: string | URL,
  packagedDir: string,
): VerifiedWebUiDiscoveryArtifact {
  let manifestBytes: Buffer;
  try {
    manifestBytes = readFileSync(manifest);
  } catch (error) {
    return {
      status: (error as NodeJS.ErrnoException).code === "ENOENT" ? "unregistered" : "unavailable",
    };
  }
  try {
    if (manifestBytes.length > 512) return { status: "mismatch" };
    const fields = JSON.parse(utf8.decode(manifestBytes)) as Record<string, unknown> | null;
    if (fields === null || Object.keys(fields).length !== 2 ||
        fields.schema !== ARTIFACT_SCHEMA || !isCatalogFingerprint(fields.catalogIdentity)) {
      return { status: "mismatch" };
    }
    const version = readWebUiDiscoveryCatalogDirectory(packagedDir);
    return version.catalogIdentity === fields.catalogIdentity
      ? { status: "verified", version }
      : { status: "mismatch" };
  } catch {
    return { status: "mismatch" };
  }
}
