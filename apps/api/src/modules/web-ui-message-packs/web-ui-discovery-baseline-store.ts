import { randomUUID } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { Binary, MongoServerError, type Collection } from "mongodb";

import type {
  WebUiDiscoveryBaseline,
  WebUiDiscoveryBaselineVersion,
} from "./web-ui-discovery-baseline.js";
import {
  identifyWebUiDiscoveryCatalog,
  isCatalogFingerprint,
  isCatalogLocaleKey,
  isCatalogPath,
  MAX_WEB_UI_DISCOVERY_CATALOG_LOCALES,
  MAX_WEB_UI_DISCOVERY_CATALOG_PATHS,
} from "./web-ui-discovery-baseline-artifact.js";

const ID = "packaged-web-ui";
const SCHEMA = 1;
const MAX_COMPRESSED_BYTES = 12 * 1024 * 1024; // Leaves BSON headroom for the exact identity ledger.
const MAX_PAYLOAD_BYTES = 96 * 1024 * 1024;
const MAX_CAS_ATTEMPTS = 8;
export const MAX_WEB_UI_DISCOVERY_RECENT_VERSIONS = 4;
export const MAX_WEB_UI_DISCOVERY_OBSERVED_IDENTITIES = 4096;

export type WebUiDiscoveryBaselineDocument = {
  readonly _id: string;
  readonly schema: number;
  readonly revision: string;
  /** Head, up to 4 other recent snapshots (newest first), then the anchor if different. */
  readonly catalogIdentities: readonly string[];
  /** Exact bootstrap-to-head order. Retired IDs cannot be promoted on rollback. */
  readonly observedCatalogIdentities: readonly string[];
  readonly payload: Binary;
};

type Version = WebUiDiscoveryBaselineVersion;
type Column = string | null | readonly (string | null)[];

function compactColumn(values: readonly (string | null)[]): Column {
  return values.every((value) => value === values[0]) ? values[0]! : values;
}

/**
 * Store English and target fingerprints only, column-wise across retained versions:
 * unchanged leaf values occur once. Gzip further shares repeated values and paths.
 */
function encode(versions: readonly Version[]): Buffer | null {
  const paths = [...new Set(versions.flatMap((item) => Object.keys(item.englishByPath)))].sort();
  const locales = [...new Set(
    versions.flatMap((item) => Object.keys(item.targetFingerprintsByLocale)),
  )].sort();
  const rows = paths.map((path) => [
    path,
    compactColumn(versions.map((item) => item.englishByPath[path] ?? null)),
    ...locales.map((locale) => compactColumn(versions.map(
      (item) => item.targetFingerprintsByLocale[locale]?.[path] ?? null,
    ))),
  ]);
  const bytes = Buffer.from(JSON.stringify([locales, rows]));
  if (bytes.length > MAX_PAYLOAD_BYTES) return null;
  const compressed = gzipSync(bytes, { level: 3 });
  return compressed.length <= MAX_COMPRESSED_BYTES ? compressed : null;
}

function malformed(): never {
  throw new Error("Malformed WEB_UI discovery baseline.");
}

function validIdList(value: unknown, max: number): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= max &&
    value.every(isCatalogFingerprint) && new Set(value).size === value.length;
}

function validMetadata(doc: Pick<WebUiDiscoveryBaselineDocument,
  "_id" | "schema" | "revision" | "catalogIdentities"
>): boolean {
  return doc._id === ID && doc.schema === SCHEMA &&
    typeof doc.revision === "string" && /^[a-f0-9-]{36}$/.test(doc.revision) &&
    validIdList(doc.catalogIdentities, MAX_WEB_UI_DISCOVERY_RECENT_VERSIONS + 2);
}

function columnValues(
  column: unknown,
  versionCount: number,
  validValue: (value: unknown) => value is string,
): readonly (string | null)[] {
  const values = Array.isArray(column) ? column : Array.from({ length: versionCount }, () => column);
  if (values.length !== versionCount || !values.every((v) => v === null || validValue(v))) {
    malformed();
  }
  return values as (string | null)[];
}

function decode(doc: WebUiDiscoveryBaselineDocument): readonly Version[] {
  const ids = doc.catalogIdentities;
  const observed = doc.observedCatalogIdentities;
  if (!validMetadata(doc) || !validIdList(observed, MAX_WEB_UI_DISCOVERY_OBSERVED_IDENTITIES) ||
      ids[0] !== observed.at(-1) || ids.at(-1) !== observed[0] ||
      (ids.length === 1 && observed.length !== 1) ||
      ids.slice(1, -1).some((id, i) => observed[observed.length - 2 - i] !== id) ||
      !(doc.payload instanceof Binary) || doc.payload.length() > MAX_COMPRESSED_BYTES) {
    malformed();
  }
  const decoded: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(
    gunzipSync(doc.payload.value(), { maxOutputLength: MAX_PAYLOAD_BYTES }),
  ));
  if (!Array.isArray(decoded) || decoded.length !== 2) malformed();
  const [locales, rows]: unknown[] = decoded;
  if (!Array.isArray(locales) ||
      !locales.every((locale) => typeof locale === "string" &&
        locale !== "en" && isCatalogLocaleKey(locale)) ||
      locales.length > (MAX_WEB_UI_DISCOVERY_CATALOG_LOCALES - 1) * ids.length ||
      new Set(locales).size !== locales.length ||
      !Array.isArray(rows) || rows.length === 0 ||
      rows.length > MAX_WEB_UI_DISCOVERY_CATALOG_PATHS * ids.length) {
    malformed();
  }
  const localesList = locales as string[];
  const versions = ids.map((catalogIdentity) => ({
    catalogIdentity,
    englishByPath: Object.create(null) as Record<string, string>,
    targetFingerprintsByLocale: Object.create(null) as Record<string, Record<string, string>>,
  }));
  const paths = new Set<string>();
  for (const row of rows as unknown[]) {
    if (!Array.isArray(row) || row.length !== 2 + localesList.length ||
        typeof row[0] !== "string" || !isCatalogPath(row[0]) || paths.has(row[0])) {
      malformed();
    }
    const path = row[0];
    paths.add(path);
    const english = columnValues(row[1], ids.length, (value): value is string =>
      typeof value === "string");
    if (english.every((value) => value === null)) malformed();
    for (const [i, version] of versions.entries()) {
      const source = english[i]!;
      if (source !== null) version.englishByPath[path] = source;
    }
    for (const [localeIndex, locale] of localesList.entries()) {
      const targets = columnValues(row[localeIndex + 2], ids.length, isCatalogFingerprint);
      for (const [i, version] of versions.entries()) {
        const target = targets[i]!;
        if (target === null) continue;
        if (english[i] === null) malformed();
        const flat = version.targetFingerprintsByLocale[locale] ??=
          Object.create(null) as Record<string, string>;
        flat[path] = target;
      }
    }
  }
  for (const item of versions) {
    const pathCount = Object.keys(item.englishByPath).length;
    const targets = Object.values(item.targetFingerprintsByLocale);
    if (pathCount === 0 || pathCount > MAX_WEB_UI_DISCOVERY_CATALOG_PATHS ||
        targets.length >= MAX_WEB_UI_DISCOVERY_CATALOG_LOCALES ||
        targets.some((flat) => Object.keys(flat).length !== pathCount) ||
        identifyWebUiDiscoveryCatalog(item.englishByPath, item.targetFingerprintsByLocale) !==
          item.catalogIdentity) {
      malformed();
    }
    for (const flat of targets) Object.freeze(flat);
    Object.freeze(item.targetFingerprintsByLocale);
    Object.freeze(item.englishByPath);
    Object.freeze(item);
  }
  return Object.freeze(versions);
}

function observation(
  status: WebUiDiscoveryBaseline["status"],
  catalogIdentity: string,
  versions: readonly Version[] = [],
): WebUiDiscoveryBaseline {
  return {
    status,
    catalogIdentity,
    currentVersion: versions[0] ?? null,
    initialAnchor: versions.at(-1) ?? null,
    previousVersions: versions.slice(1),
  };
}

type BaselineCollection = Pick<Collection<WebUiDiscoveryBaselineDocument>,
  "findOne" | "insertOne" | "replaceOne">;

export function createWebUiDiscoveryBaselineStore(collection: BaselineCollection) {
  const readConcern = { level: "majority" } as const;
  const writeConcern = { w: "majority" } as const;
  let cached: { revision: string; versions: readonly Version[] } | null = null;

  return {
    /** Only startup calls this with the locally verified artifact. */
    async register(version: Version): Promise<WebUiDiscoveryBaseline["status"]> {
      for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
        const current = await collection.findOne({ _id: ID }, { readConcern });
        const retained = current ? decode(current) : [];
        if (current?.catalogIdentities[0] === version.catalogIdentity) {
          cached = { revision: current.revision, versions: retained };
          return "ready";
        }
        if (current?.observedCatalogIdentities.includes(version.catalogIdentity)) {
          return "mismatch";
        }
        const observed = [...(current?.observedCatalogIdentities ?? []), version.catalogIdentity];
        if (observed.length > MAX_WEB_UI_DISCOVERY_OBSERVED_IDENTITIES) return "unavailable";
        const anchor = retained.at(-1);
        const previous = retained.slice(0, -1).slice(0, MAX_WEB_UI_DISCOVERY_RECENT_VERSIONS);
        let next = anchor ? [version, ...previous, anchor] : [version];
        let payload = encode(next);
        while (!payload && previous.length) {
          previous.pop();
          next = [version, ...previous, anchor!];
          payload = encode(next);
        }
        if (!payload) return "unavailable"; // Never drop or replace the anchor to make room.
        const document: WebUiDiscoveryBaselineDocument = {
          _id: ID,
          schema: SCHEMA,
          revision: randomUUID(),
          catalogIdentities: next.map((item) => item.catalogIdentity),
          observedCatalogIdentities: observed,
          payload: new Binary(payload),
        };
        if (current) {
          const result = await collection.replaceOne(
            { _id: ID, revision: current.revision }, document, { writeConcern },
          );
          if (result.matchedCount !== 1) continue;
        } else {
          try {
            await collection.insertOne(document, { writeConcern });
          } catch (error) {
            if (error instanceof MongoServerError && error.code === 11000) continue;
            throw error;
          }
        }
        cached = { revision: document.revision, versions: next };
        return "ready";
      }
      return "unavailable";
    },

    /** Never writes. An old instance in a rollout/rollback cannot compare against a newer head. */
    async read(catalogIdentity: string): Promise<WebUiDiscoveryBaseline> {
      try {
        const metadata = await collection.findOne({ _id: ID }, {
          projection: { schema: 1, revision: 1, catalogIdentities: 1 },
          readConcern,
        });
        if (!metadata) return observation("unregistered", catalogIdentity);
        if (!validMetadata(metadata)) return observation("unavailable", catalogIdentity);
        if (metadata.catalogIdentities[0] !== catalogIdentity) {
          return observation("mismatch", catalogIdentity);
        }
        if (cached?.revision !== metadata.revision) {
          const doc = await collection.findOne(
            { _id: ID, revision: metadata.revision }, { readConcern },
          );
          if (!doc) return observation("unavailable", catalogIdentity);
          cached = { revision: doc.revision, versions: decode(doc) };
        }
        if (cached.versions[0]?.catalogIdentity !== catalogIdentity) {
          return observation("mismatch", catalogIdentity);
        }
        return observation("ready", catalogIdentity, cached.versions);
      } catch {
        return observation("unavailable", catalogIdentity);
      }
    },
  };
}
