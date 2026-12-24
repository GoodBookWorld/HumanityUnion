/**
 * Discover unsigned review candidates from local catalog edits and Admin exports.
 * The base is the before state for both English and locale catalogs. Unchanged
 * packaged wording is not a candidate just because it differs from published text.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";

import {
  PACKAGED_WEB_UI_CATALOGS_DIR,
  resolvePackagedWebUiCatalog,
} from "../apps/api/src/modules/web-ui-message-packs/packaged-web-ui-catalog.js";
import { selectedTranslationProtectionError } from "../apps/api/src/modules/web-ui-message-packs/plan-selected-packaged-web-ui-updates.js";
import { hasCompatibleReviewStructure } from "../apps/api/src/modules/web-ui-message-packs/plan-translation-review.js";
import {
  parseTranslationReviewEvidence,
  type TranslationReviewCandidate,
} from "../apps/api/src/modules/web-ui-message-packs/translation-review-evidence.js";
import {
  compareWebUiCatalogParity,
  flattenWebUiCatalogLeaves,
  formatWebUiCatalogParityReport,
} from "../apps/api/src/modules/web-ui-message-packs/web-ui-catalog-parity.js";
import { normalizeLanguageRegistryLocaleKey } from "../packages/types/src/domain/language-registry.js";
import { isOrdinaryCoverageRequiredPath } from "../packages/types/src/domain/web-ui-coverage-ownership.js";

type Catalog = Readonly<Record<string, unknown>>;

const root = fileURLToPath(new URL("../", import.meta.url));
const webCatalogPath = "apps/web/src/features/i18n/messages";
const usage = `Usage: node --import tsx scripts/discover-web-ui-translation-review.ts \\
  --base <full-commit-sha> --id <batch-id> --title <batch-title> \\
  --published <admin-export.json> [--published <another-admin-export.json> ...]`;

const isCatalog = (value: unknown): value is Catalog =>
  value != null && typeof value === "object" && !Array.isArray(value);

function isSafePath(path: string): boolean {
  return (
    path.length <= 512 &&
    path
      .split(".")
      .every(
        (part) =>
          part &&
          !/[^A-Za-z0-9_-]/.test(part) &&
          part !== "prototype" &&
          !Object.hasOwn(Object.prototype, part),
      )
  );
}

/** Distinguish true absence from a conflicting ancestor or a literal dotted key. */
function inspectPath(tree: Catalog, path: string) {
  let node: unknown = tree;
  const parts = path.split(".");
  for (const [index, part] of parts.entries()) {
    if (!isCatalog(node)) return { kind: "blocked" } as const;
    for (let end = index + 2; end <= parts.length; end += 1) {
      if (Object.hasOwn(node, parts.slice(index, end).join("."))) {
        return { kind: "ambiguous" } as const;
      }
    }
    if (!Object.hasOwn(node, part)) return { kind: "missing" } as const;
    node = node[part];
  }
  return { kind: "present", value: node } as const;
}

function stringValue(leaf: ReturnType<typeof inspectPath>): string | undefined {
  return leaf.kind === "present" && typeof leaf.value === "string" ? leaf.value : undefined;
}

export function discoverWebUiTranslationReview(input: {
  id: string;
  title: string;
  baseEnglish: Catalog;
  english: Catalog;
  locales: readonly {
    locale: string;
    published: Catalog;
    baseTarget: Catalog;
    packagedTarget: Catalog;
  }[];
}) {
  const entries: TranslationReviewCandidate[] = [];
  const skipped: { locale: string; path: string; reason: string }[] = [];
  const paths = [...flattenWebUiCatalogLeaves(input.english).keys()]
    .filter(isOrdinaryCoverageRequiredPath)
    .sort();
  const locales = new Map<string, (typeof input.locales)[number]>();
  for (const locale of input.locales) {
    const key = normalizeLanguageRegistryLocaleKey(locale.locale);
    if (locales.has(key)) throw new Error(`Duplicate published export locale: ${locale.locale}`);
    locales.set(key, locale);
  }

  for (const key of [...locales.keys()].sort()) {
    const { locale, published, baseTarget, packagedTarget } = locales.get(key)!;
    for (const path of paths) {
      const skip = (reason: string) => skipped.push({ locale, path, reason });
      if (!isSafePath(path)) {
        skip("unsafe path");
        continue;
      }
      const source = stringValue(inspectPath(input.english, path));
      const beforeSource = inspectPath(input.baseEnglish, path);
      const beforeTarget = inspectPath(baseTarget, path);
      const target = stringValue(inspectPath(packagedTarget, path));
      if (
        source == null ||
        beforeSource.kind === "ambiguous" ||
        beforeTarget.kind === "ambiguous"
      ) {
        skip("English path is invalid or a catalog contains an ambiguous dotted key");
        continue;
      }
      const previousSource = stringValue(beforeSource);
      const sourceChanged = source !== previousSource;
      if (!sourceChanged && target === stringValue(beforeTarget)) continue;

      const live = inspectPath(published, path);
      const existing = stringValue(live);
      if (!sourceChanged && existing !== undefined && existing === target) continue;

      if (!source.trim() || previousSource?.trim() === "" || !target?.trim()) {
        skip("blank current/previous English or missing/blank packaged target");
        continue;
      }
      const normalizedTarget = target.trim().normalize();
      if (
        normalizedTarget === source.trim().normalize() ||
        normalizedTarget === previousSource?.trim().normalize()
      ) {
        skip("packaged target copies current or previous English");
        continue;
      }
      if (live.kind !== "missing" && existing === undefined) {
        skip("published value or ancestor is not a safe string path");
        continue;
      }
      const expectedTarget = existing ?? null;
      const protection = selectedTranslationProtectionError(path, expectedTarget, target, source);
      if (protection) {
        skip(protection);
        continue;
      }
      if (!hasCompatibleReviewStructure(source, target)) {
        skip(
          "packaged target fails WEB_UI review structure (ICU, placeholders, rich text, routes, or markers)",
        );
        continue;
      }
      if (
        [source, previousSource, existing, target].some((value) => (value?.length ?? 0) > 8_192)
      ) {
        skip("text exceeds the review manifest length limit");
        continue;
      }

      entries.push({
        locale,
        path,
        operation:
          expectedTarget === null ? "insert" : expectedTarget === target ? "confirm" : "replace",
        source,
        ...(sourceChanged && previousSource !== undefined ? { previousSource } : {}),
        expectedTarget,
        target,
      });
    }
  }

  return {
    document: {
      schemaVersion: 1 as const,
      batches: entries.length ? [{ id: input.id, title: input.title, entries }] : [],
    },
    skipped,
  };
}

function readCatalog(value: unknown, label: string): Catalog {
  if (!isCatalog(value)) throw new Error(`${label}: expected a catalog object`);
  return value;
}

function readPublishedExport(file: string) {
  const data: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (
    !isCatalog(data) ||
    typeof data.locale !== "string" ||
    data.locale.length > 63 ||
    data.locale !== data.locale.trim() ||
    !/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(data.locale) ||
    normalizeLanguageRegistryLocaleKey(data.locale) === "en" ||
    data.status !== "published" ||
    typeof data.revision !== "number" ||
    !Number.isSafeInteger(data.revision) ||
    data.revision < 1 ||
    !isCatalog(data.messages) ||
    !(
      data.sourceFingerprintsByPath === null ||
      (isCatalog(data.sourceFingerprintsByPath) &&
        Object.values(data.sourceFingerprintsByPath).every((value) => typeof value === "string"))
    )
  ) {
    throw new Error(`${file}: expected a published, non-English Admin catalog export`);
  }
  return { locale: data.locale, published: data.messages };
}

function git(...args: string[]): string {
  return execFileSync("git", ["--no-replace-objects", ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function main() {
  const { values } = parseArgs({
    options: {
      base: { type: "string" },
      id: { type: "string" },
      title: { type: "string" },
      published: { type: "string", multiple: true },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const { base, id, title, published } = values;
  if (!base || !id?.trim() || !title?.trim() || !published?.length) throw new Error(usage);
  if (
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(base) ||
    git("rev-parse", "--verify", `${base}^{commit}`).trim() !== base.toLowerCase()
  ) {
    throw new Error("--base must be a full Git commit SHA");
  }

  const webMessagesDir = join(root, webCatalogPath);
  const parity = compareWebUiCatalogParity({
    webMessagesDir,
    packagedDir: PACKAGED_WEB_UI_CATALOGS_DIR,
  });
  if (!parity.ok) throw new Error(formatWebUiCatalogParityReport(parity));

  const baseFiles = git("ls-tree", "--name-only", "-z", `${base}:${webCatalogPath}`).split("\0");
  function baseCatalog(locale: string): Catalog {
    const files = baseFiles.filter(
      (file) =>
        file.endsWith(".json") &&
        normalizeLanguageRegistryLocaleKey(file.slice(0, -5)) ===
          normalizeLanguageRegistryLocaleKey(locale),
    );
    if (files.length > 1 || (locale === "en" && files.length !== 1)) {
      throw new Error(`Expected one unambiguous ${locale} catalog at ${base}`);
    }
    if (files.length === 0) return {};
    const ref = `${base}:${webCatalogPath}/${files[0]}`;
    return readCatalog(JSON.parse(git("cat-file", "blob", ref)), ref);
  }

  function checkoutCatalog(locale: string): Catalog {
    const location = resolvePackagedWebUiCatalog(locale);
    if (location.outcome !== "found") {
      throw new Error(
        location.outcome === "collision" ? location.detail : `No packaged ${locale} catalog`,
      );
    }
    const webFile = join(webMessagesDir, `${location.fileStem}.json`);
    const web = readCatalog(JSON.parse(readFileSync(webFile, "utf8")), webFile);
    const api = readCatalog(JSON.parse(readFileSync(location.filePath, "utf8")), location.filePath);
    // The parity helper compares flattened leaves. Also reject different tree
    // shapes that flatten to the same dotted path, such as a literal "a.b" key.
    if (!isDeepStrictEqual(web, api))
      throw new Error(`WEB/API catalog shape differs for ${locale}`);
    return api;
  }

  const { document, skipped } = discoverWebUiTranslationReview({
    id,
    title,
    baseEnglish: baseCatalog("en"),
    english: checkoutCatalog("en"),
    locales: published.map((file) => {
      const snapshot = readPublishedExport(file);
      return {
        ...snapshot,
        baseTarget: baseCatalog(snapshot.locale),
        packagedTarget: checkoutCatalog(snapshot.locale),
      };
    }),
  });
  for (const { locale, path, reason } of skipped) {
    console.error(`Skipped ${locale} ${JSON.stringify(path)}: ${reason}`);
  }
  // Validate the final shape and limits, but emit only the original unsigned data.
  parseTranslationReviewEvidence(document);
  console.log(JSON.stringify(document, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
