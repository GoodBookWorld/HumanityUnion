/**
 * Validate remote WEB_UI message trees against bundled English foundation paths.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  isParticipantWebUiRequiredPath,
  isPublicReaderWebUiRequiredPath,
  normalizeLanguageRegistryLocaleKey,
  type WebUiMessagePackPreparationScope,
  type WebUiMessagePackValidationReport,
  type WebUiMessageTree,
} from "@hu/types";

import { loadPackagedWebUiCatalog } from "./packaged-web-ui-catalog.js";
import { advanceIcuApostropheFriendly } from "./web-ui-icu-apostrophe.js";
import { extractInternalRoutePaths } from "./web-ui-message-structure-protect.js";

const here = path.dirname(fileURLToPath(import.meta.url));
/** Dev/fallback only — production/Docker prefer packaged API assets. */
const ENGLISH_MESSAGES_PATH = path.resolve(
  here,
  "../../../../web/src/features/i18n/messages/en.json",
);

type MessagePack = Record<string, unknown>;

let englishPathSet: ReadonlySet<string> | null = null;
let englishValueMap: ReadonlyMap<string, string> | null = null;

const MESSAGE_ARGUMENT = /^[A-Za-z_][A-Za-z0-9_]*/;

export interface MessageStructureInspection {
  readonly placeholders: readonly string[];
  readonly richTags: readonly string[];
  readonly balanced: boolean;
}

/**
 * Top-level next-intl arguments only.
 * Words inside an ICU branch, such as `{count, plural, =0 {No proposals}}`, are not variables.
 * Apostrophes follow ICU 4.8 apostrophe-friendly rules (see `advanceIcuApostropheFriendly`).
 */
export function inspectMessageStructure(value: string): MessageStructureInspection {
  const placeholders: string[] = [];
  const richTags: string[] = [];
  const tagPattern = /<([A-Za-z][A-Za-z0-9]*)\b/g;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = tagPattern.exec(value))) {
    richTags.push(tagMatch[1] ?? "");
  }

  let balanced = true;
  let index = 0;
  while (index < value.length) {
    if (value[index] === "'") {
      // Quoted syntax runs are skipped — braces inside are not placeholders.
      index = advanceIcuApostropheFriendly(value, index).nextIndex;
      continue;
    }
    if (value[index] !== "{") {
      index += 1;
      continue;
    }

    const argument = MESSAGE_ARGUMENT.exec(value.slice(index + 1));
    if (argument?.[0]) {
      placeholders.push(argument[0]);
    }

    const argHead = value.slice(index, Math.min(value.length, index + 48)).toLowerCase();
    const numberSignRequiresQuote =
      argHead.includes(", plural") || argHead.includes(", selectordinal");

    let depth = 1;
    index += 1;
    while (index < value.length && depth > 0) {
      if (value[index] === "'") {
        index = advanceIcuApostropheFriendly(value, index, {
          numberSignRequiresQuote,
        }).nextIndex;
        continue;
      }
      if (value[index] === "{") {
        depth += 1;
      } else if (value[index] === "}") {
        depth -= 1;
      }
      index += 1;
    }
    if (depth !== 0) {
      balanced = false;
    }
  }

  return { placeholders, richTags, balanced };
}

function sameTokenList(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) {
    return false;
  }
  const sortedLeft = [...left].sort();
  const sortedRight = [...right].sort();
  return sortedLeft.every((token, tokenIndex) => token === sortedRight[tokenIndex]);
}

export function describeStructureMismatch(english: string, target: string): string | null {
  const source = inspectMessageStructure(english);
  const translated = inspectMessageStructure(target);
  const problems: string[] = [];
  if (source.balanced && !translated.balanced) {
    problems.push("invalid message structure");
  }
  if (!sameTokenList(source.placeholders, translated.placeholders)) {
    const missing = source.placeholders.filter((token) => !translated.placeholders.includes(token));
    const extra = translated.placeholders.filter((token) => !source.placeholders.includes(token));
    if (missing.length > 0) {
      problems.push(`missing ${missing.map((token) => `{${token}}`).join(", ")}`);
    }
    if (extra.length > 0) {
      problems.push(`unexpected ${extra.map((token) => `{${token}}`).join(", ")}`);
    }
    if (missing.length === 0 && extra.length === 0) {
      problems.push("placeholder count differs");
    }
  }
  const sourceRoutes = extractInternalRoutePaths(english);
  const translatedRoutes = extractInternalRoutePaths(target, new Set(sourceRoutes));
  if (sourceRoutes.join("\n") !== translatedRoutes.join("\n")) {
    problems.push("route path differs");
  }
  if (!sameTokenList(source.richTags, translated.richTags)) {
    const missing = source.richTags.filter((token) => !translated.richTags.includes(token));
    const extra = translated.richTags.filter((token) => !source.richTags.includes(token));
    if (missing.length > 0) {
      problems.push(`missing ${missing.map((token) => `<${token}>`).join(", ")}`);
    }
    if (extra.length > 0) {
      problems.push(`unexpected ${extra.map((token) => `<${token}>`).join(", ")}`);
    }
    if (missing.length === 0 && extra.length === 0) {
      problems.push("rich-text tag count differs");
    }
  }
  return problems.length > 0 ? problems.join("; ") : null;
}

function readPathValue(messages: MessagePack, dottedPath: string): unknown {
  let current: unknown = messages;
  for (const segment of dottedPath.split(".")) {
    if (current == null || typeof current !== "object" || Array.isArray(current)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function projectEnglishTree(paths: readonly string[]): WebUiMessageTree {
  const english = loadBundledEnglishWebUiMessagePack();
  const root: Record<string, unknown> = {};
  for (const pathKey of paths) {
    const value = readPathValue(english, pathKey);
    if (typeof value !== "string") {
      continue;
    }
    const segments = pathKey.split(".");
    let cursor = root;
    for (let index = 0; index < segments.length - 1; index += 1) {
      const segment = segments[index] ?? "";
      const next = cursor[segment];
      if (next == null || typeof next !== "object" || Array.isArray(next)) {
        cursor[segment] = {};
      }
      cursor = cursor[segment] as Record<string, unknown>;
    }
    const leaf = segments[segments.length - 1] ?? "";
    cursor[leaf] = value;
  }
  return root as WebUiMessageTree;
}

/** English catalog slice. "public" scope = ordinary Public ∪ Participant (15D.2). */
export function selectEnglishWebUiMessages(scope: WebUiMessagePackPreparationScope): {
  readonly messages: WebUiMessageTree;
  readonly publicRequiredKeyCount: number;
  readonly participantRequiredKeyCount: number;
  readonly fullCatalogKeyCount: number;
  readonly selectedPaths: readonly string[];
} {
  const english = loadBundledEnglishWebUiMessagePack();
  const allPaths = collectStringPaths(english);
  const publicPaths = allPaths.filter((pathKey) => isPublicReaderWebUiRequiredPath(pathKey));
  const participantPaths = allPaths.filter((pathKey) =>
    isParticipantWebUiRequiredPath(pathKey),
  );
  const ordinaryPaths = [
    ...new Set([
      ...publicPaths,
      ...participantPaths,
    ]),
  ].sort();
  const selectedPaths = scope === "full" ? allPaths : ordinaryPaths;
  return {
    messages: projectEnglishTree(selectedPaths),
    publicRequiredKeyCount: publicPaths.length,
    participantRequiredKeyCount: participantPaths.length,
    fullCatalogKeyCount: allPaths.length,
    selectedPaths,
  };
}

function collectStringPaths(messages: MessagePack, prefix = ""): string[] {
  const paths: string[] = [];
  for (const [key, value] of Object.entries(messages)) {
    const pathKey = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") {
      paths.push(pathKey);
      continue;
    }
    if (value != null && typeof value === "object" && !Array.isArray(value)) {
      paths.push(...collectStringPaths(value as MessagePack, pathKey));
    }
  }
  return paths;
}

export function loadBundledEnglishWebUiMessagePack(): MessagePack {
  const packaged = loadPackagedWebUiCatalog("en");
  if (packaged) {
    return packaged as MessagePack;
  }
  if (!existsSync(ENGLISH_MESSAGES_PATH)) {
    throw new Error("English WEB_UI foundation catalog is missing from packaged assets.");
  }
  return JSON.parse(readFileSync(ENGLISH_MESSAGES_PATH, "utf8")) as MessagePack;
}

/**
 * Dev/test helper: load a locale message tree from apps/web when present.
 * Activation adoption must not rely on this path — use packaged API assets instead.
 *
 * Gate A — resolve by IDENTITY KEY so `zh-hant` loads `zh-Hant.json` without
 * inventing Registry spelling. Does not change bundled-vs-published precedence.
 */
export function loadBundledWebUiMessagePackFromFs(locale: string): MessagePack | null {
  const trimmed = locale.trim();
  if (!trimmed) {
    return null;
  }
  const candidates = resolveBundledWebUiFilenameStems(trimmed);
  for (const stem of candidates) {
    try {
      const filePath = path.resolve(
        here,
        `../../../../web/src/features/i18n/messages/${stem}.json`,
      );
      if (!existsSync(filePath)) {
        continue;
      }
      return JSON.parse(readFileSync(filePath, "utf8")) as MessagePack;
    } catch {
      /* try next stem */
    }
  }
  return null;
}

/** localeKey → unique on-disk filename stem (preserves casing, e.g. zh-Hant). */
let bundledStemByLocaleKey: Map<string, string> | null = null;

function bundledMessagesDir(): string {
  return path.resolve(here, "../../../../web/src/features/i18n/messages");
}

function getBundledStemIndex(): Map<string, string> {
  if (bundledStemByLocaleKey) {
    return bundledStemByLocaleKey;
  }
  const index = new Map<string, string>();
  const dir = bundledMessagesDir();
  if (!existsSync(dir)) {
    bundledStemByLocaleKey = index;
    return index;
  }
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".json")) {
        continue;
      }
      const stem = name.slice(0, -".json".length);
      const localeKey = normalizeLanguageRegistryLocaleKey(stem);
      if (!localeKey || index.has(localeKey)) {
        continue;
      }
      index.set(localeKey, stem);
    }
  } catch {
    /* empty index */
  }
  bundledStemByLocaleKey = index;
  return index;
}

function resolveBundledWebUiFilenameStems(locale: string): readonly string[] {
  const trimmed = locale.trim();
  const fromIndex = getBundledStemIndex().get(normalizeLanguageRegistryLocaleKey(trimmed));
  if (fromIndex && fromIndex !== trimmed) {
    return [fromIndex, trimmed];
  }
  if (fromIndex) {
    return [fromIndex];
  }
  return [trimmed];
}

/** Test-only — clear bundled stem index after fixture mutation. */
export function resetBundledWebUiStemIndexForTests(): void {
  bundledStemByLocaleKey = null;
}

function englishFoundationPaths(): ReadonlySet<string> {
  if (englishPathSet) {
    return englishPathSet;
  }
  englishPathSet = new Set(collectStringPaths(loadBundledEnglishWebUiMessagePack()));
  return englishPathSet;
}

function englishFoundationValues(): ReadonlyMap<string, string> {
  if (englishValueMap) {
    return englishValueMap;
  }
  const values = new Map<string, string>();
  function walk(node: MessagePack, prefix: string): void {
    for (const [key, value] of Object.entries(node)) {
      const pathKey = prefix ? `${prefix}.${key}` : key;
      if (typeof value === "string") {
        values.set(pathKey, value);
        continue;
      }
      if (value != null && typeof value === "object" && !Array.isArray(value)) {
        walk(value as MessagePack, pathKey);
      }
    }
  }
  walk(loadBundledEnglishWebUiMessagePack(), "");
  englishValueMap = values;
  return values;
}

/** Test-only — clear cached English path set after fixture mutation. */
export function resetEnglishWebUiPathCacheForTests(): void {
  englishPathSet = null;
  englishValueMap = null;
}

export function validateWebUiMessageTreeAgainstEnglish(
  messages: WebUiMessageTree,
): WebUiMessagePackValidationReport {
  if (messages == null || typeof messages !== "object" || Array.isArray(messages)) {
    return {
      acceptedKeyCount: 0,
      rejectedUnknownPaths: ["(messages root must be an object)"],
      rejectedNonStringPaths: [],
      emptyPaths: [],
      placeholderMismatchPaths: [],
    };
  }

  const allowed = englishFoundationPaths();
  const englishValues = englishFoundationValues();
  const rejectedUnknownPaths: string[] = [];
  const rejectedNonStringPaths: string[] = [];
  const emptyPaths: string[] = [];
  const placeholderMismatchPaths: string[] = [];
  let acceptedKeyCount = 0;

  function walk(node: unknown, prefix: string): void {
    if (typeof node === "string") {
      if (!allowed.has(prefix)) {
        rejectedUnknownPaths.push(prefix);
        return;
      }
      if (node.trim() === "") {
        emptyPaths.push(prefix);
      }
      const english = englishValues.get(prefix);
      if (english != null) {
        const mismatch = describeStructureMismatch(english, node);
        if (mismatch) {
          placeholderMismatchPaths.push(`${prefix} (${mismatch})`);
        }
      }
      acceptedKeyCount += 1;
      return;
    }
    if (node != null && typeof node === "object" && !Array.isArray(node)) {
      for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
        const pathKey = prefix ? `${prefix}.${key}` : key;
        walk(value, pathKey);
      }
      return;
    }
    rejectedNonStringPaths.push(prefix || "(root)");
  }

  walk(messages, "");
  return {
    acceptedKeyCount,
    rejectedUnknownPaths,
    rejectedNonStringPaths,
    emptyPaths,
    placeholderMismatchPaths,
  };
}

function readStringLeaf(messages: WebUiMessageTree, dottedPath: string): string | undefined {
  let cursor: unknown = messages;
  for (const segment of dottedPath.split(".")) {
    if (cursor == null || typeof cursor !== "object" || Array.isArray(cursor)) {
      return undefined;
    }
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return typeof cursor === "string" ? cursor : undefined;
}

function foundationEntryPath(entry: string): string {
  const splitAt = entry.indexOf(" (");
  return splitAt > 0 ? entry.slice(0, splitAt) : entry;
}

/**
 * English-foundation failures that are not already stored on published string leaves.
 * Add missing translations uses this so a previously published mismatch does not
 * block new keys. A null existing tree validates every path.
 */
export function listBlockingWebUiFoundationFailures(input: {
  readonly existing: WebUiMessageTree | null;
  readonly next: WebUiMessageTree;
}): Pick<
  WebUiMessagePackValidationReport,
  "rejectedUnknownPaths" | "rejectedNonStringPaths" | "placeholderMismatchPaths"
> {
  const report = validateWebUiMessageTreeAgainstEnglish(input.next);
  if (input.existing == null) {
    return {
      rejectedUnknownPaths: report.rejectedUnknownPaths,
      rejectedNonStringPaths: report.rejectedNonStringPaths,
      placeholderMismatchPaths: report.placeholderMismatchPaths,
    };
  }
  const existingPaths = new Set(collectStringPaths(input.existing as MessagePack));
  const isNew = (entry: string): boolean => !existingPaths.has(foundationEntryPath(entry));
  return {
    rejectedUnknownPaths: report.rejectedUnknownPaths.filter(isNew),
    rejectedNonStringPaths: report.rejectedNonStringPaths.filter(isNew),
    placeholderMismatchPaths: report.placeholderMismatchPaths.filter(isNew),
  };
}

export function webUiFoundationFailuresBlockPersist(
  failures: Pick<
    WebUiMessagePackValidationReport,
    "rejectedUnknownPaths" | "rejectedNonStringPaths" | "placeholderMismatchPaths"
  >,
): boolean {
  return (
    failures.rejectedUnknownPaths.length > 0 ||
    failures.rejectedNonStringPaths.length > 0 ||
    failures.placeholderMismatchPaths.length > 0
  );
}

/** True when any previously stored string leaf is missing or different in `next`. */
export function existingWebUiLeavesChanged(
  existing: WebUiMessageTree,
  next: WebUiMessageTree,
): boolean {
  for (const pathKey of collectStringPaths(existing as MessagePack)) {
    if (readStringLeaf(existing, pathKey) !== readStringLeaf(next, pathKey)) {
      return true;
    }
  }
  return false;
}

/** String leaves whose stored text differs, including leaves added or removed. */
export function changedWebUiLeafPaths(
  existing: WebUiMessageTree,
  next: WebUiMessageTree,
): string[] {
  const paths = new Set<string>([
    ...collectStringPaths(existing as MessagePack),
    ...collectStringPaths(next as MessagePack),
  ]);
  const changed: string[] = [];
  for (const pathKey of paths) {
    if (readStringLeaf(existing, pathKey) !== readStringLeaf(next, pathKey)) {
      changed.push(pathKey);
    }
  }
  changed.sort();
  return changed;
}

export function readWebUiStringLeaf(
  messages: WebUiMessageTree,
  dottedPath: string,
): string | undefined {
  return readStringLeaf(messages, dottedPath);
}

export { collectStringPaths };
