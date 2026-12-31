import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import {
  normalizeLanguageRegistryLocaleKey,
  type LocalizationRuntimeReviewSnapshot,
  type LocalizationTranslationReviewBatch,
  type WebUiMessagePackRecord,
} from "@hu/types";
import { MongoServerError } from "mongodb";

import { MONGO_COLLECTIONS } from "../../infrastructure/mongodb/mongo-collections.js";
import { isMongoConfigured } from "../../infrastructure/mongodb/mongo-config.js";
import { connectMongoClient } from "../../infrastructure/mongodb/mongo-connection.js";
import { getMongoCollection } from "../../infrastructure/mongodb/mongo-database.js";

export interface TranslationReviewCandidate {
  readonly locale: string;
  readonly path: string;
  readonly operation: "insert" | "confirm" | "replace";
  readonly source: string;
  readonly previousSource?: string;
  readonly expectedTarget: string | null;
  readonly target: string;
  readonly packagedFingerprint?: string | null;
  readonly languageNeutral?: true;
}

export interface TranslationReviewEvidenceBatch {
  readonly id: string;
  readonly title: string;
  readonly reviewNote?: string;
  readonly entries: readonly TranslationReviewCandidate[];
  readonly evidenceDigest: string;
  readonly runtimeSnapshot?: LocalizationRuntimeReviewSnapshot;
}

export interface TranslationReviewApproval {
  readonly evidenceDigest: string;
  readonly approvedAt: string;
  readonly approvedByParticipantId: string;
}

const MANIFEST_URL = new URL(
  "../../../assets/web-ui-translation-review-candidates.json",
  import.meta.url,
);
const MANIFEST_SCHEMA_VERSION = 1;
const EVIDENCE_DIGEST_VERSION = 1;
// Bump independently of the schema/digest format when the review validation policy changes.
const VALIDATION_POLICY_VERSION = 1;
const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
const MAX_BATCHES = 100;
const MAX_BATCH_ENTRIES = 250;
const MAX_TOTAL_ENTRIES = 2_000;
const MAX_MESSAGE_LENGTH = 8_192;

function invalid(at: string, reason: string): never {
  throw new Error(`Invalid WEB_UI translation review evidence at ${at}: ${reason}.`);
}

function manifestObject(
  value: unknown,
  at: string,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    invalid(at, "expected a plain object");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    invalid(at, "expected a plain object");
  }
  for (const key of Reflect.ownKeys(value)) {
    if (
      typeof key !== "string" ||
      (!required.includes(key) && !optional.includes(key)) ||
      !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key)!, "value")
    ) {
      invalid(at, "unexpected field");
    }
  }
  if (required.some((key) => !Object.hasOwn(value, key))) {
    invalid(at, "missing required field");
  }
  return value as Record<string, unknown>;
}

function manifestArray(value: unknown, at: string, min: number, max: number): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    invalid(at, `expected an array with ${min} to ${max} items`);
  }
  // Use only own indexed values; an arbitrary input to the parser can have holes,
  // accessor properties, or an overridden iterable.
  return Array.from({ length: value.length }, (_, index) => {
    const item = Object.getOwnPropertyDescriptor(value, index);
    if (!item || !Object.hasOwn(item, "value")) {
      invalid(`${at}[${index}]`, "expected a JSON array item");
    }
    return item.value as unknown;
  });
}

function text(value: unknown, at: string, maxLength: number, allowBlank = false): string {
  if (typeof value !== "string" || value.length > maxLength || (!allowBlank && !value.trim())) {
    invalid(
      at,
      `expected ${allowBlank ? "a" : "a non-blank"} string up to ${maxLength} characters`,
    );
  }
  return value;
}

function parseCandidate(value: unknown, at: string): TranslationReviewCandidate {
  const row = manifestObject(
    value,
    at,
    ["locale", "path", "operation", "source", "expectedTarget", "target"],
    ["previousSource", "packagedFingerprint", "languageNeutral"],
  );
  const locale = text(row.locale, `${at}.locale`, 63);
  if (!/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(locale) || locale !== locale.trim()) {
    invalid(`${at}.locale`, "expected a locale tag");
  }
  const path = text(row.path, `${at}.path`, 512);
  if (
    path
      .split(".")
      .some(
        (part) =>
          !part ||
          /[^A-Za-z0-9_-]/.test(part) ||
          part === "prototype" ||
          Object.hasOwn(Object.prototype, part),
      )
  ) {
    invalid(`${at}.path`, "expected a safe dotted message path");
  }
  const operation = row.operation;
  if (operation !== "insert" && operation !== "confirm" && operation !== "replace") {
    invalid(`${at}.operation`, "expected insert, confirm, or replace");
  }
  const source = text(row.source, `${at}.source`, MAX_MESSAGE_LENGTH);
  const previousSource = Object.hasOwn(row, "previousSource")
    ? text(row.previousSource, `${at}.previousSource`, MAX_MESSAGE_LENGTH)
    : undefined;
  const expectedTarget =
    row.expectedTarget === null
      ? null
      : text(row.expectedTarget, `${at}.expectedTarget`, MAX_MESSAGE_LENGTH, true);
  const target = text(row.target, `${at}.target`, MAX_MESSAGE_LENGTH);
  const packagedFingerprint = row.packagedFingerprint;
  if (Object.hasOwn(row, "packagedFingerprint") && packagedFingerprint !== null &&
      (typeof packagedFingerprint !== "string" || !/^[a-f0-9]{64}$/.test(packagedFingerprint))) {
    invalid(`${at}.packagedFingerprint`, "expected a fingerprint or null");
  }
  if (Object.hasOwn(row, "languageNeutral") && row.languageNeutral !== true) {
    invalid(`${at}.languageNeutral`, "expected true when present");
  }
  const languageNeutral = row.languageNeutral === true;
  if (languageNeutral && target.trim().normalize() !== source.trim().normalize()) {
    invalid(at, "language-neutral wording must match the current English source");
  }
  if (
    (operation === "insert" && expectedTarget !== null) ||
    (operation === "confirm" && expectedTarget !== target) ||
    (operation === "replace" && (expectedTarget === null || expectedTarget === target))
  ) {
    invalid(at, "expectedTarget and target do not match the operation");
  }
  return Object.freeze({
    locale,
    path,
    operation,
    source,
    ...(previousSource === undefined ? {} : { previousSource }),
    expectedTarget,
    target,
    ...(packagedFingerprint === null || typeof packagedFingerprint === "string"
      ? { packagedFingerprint } : {}),
    ...(languageNeutral ? { languageNeutral: true as const } : {}),
  });
}

function candidateKey(entry: TranslationReviewCandidate): string {
  return `${normalizeLanguageRegistryLocaleKey(entry.locale)}:${entry.path}`;
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function digestBatch(
  id: string,
  title: string,
  reviewNote: string | undefined,
  entries: readonly TranslationReviewCandidate[],
  runtimeSnapshot?: LocalizationRuntimeReviewSnapshot,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        "web-ui-translation-review-evidence",
        EVIDENCE_DIGEST_VERSION,
        VALIDATION_POLICY_VERSION,
        MANIFEST_SCHEMA_VERSION,
        id,
        title,
        reviewNote ?? null,
        entries.map(
          ({ locale, path, operation, source, previousSource, expectedTarget, target, packagedFingerprint, languageNeutral }) => [
            locale,
            path,
            operation,
            source,
            previousSource ?? null,
            expectedTarget,
            target,
            ...(runtimeSnapshot ? [packagedFingerprint] : []),
            ...(runtimeSnapshot && languageNeutral ? [true] : []),
          ],
        ),
        ...(runtimeSnapshot ? [["runtime-v1", runtimeSnapshot.packId, runtimeSnapshot.revision, runtimeSnapshot.updatedAt]] : []),
      ]),
    )
    .digest("hex");
}

export function parseTranslationReviewEvidence(
  value: unknown,
): readonly TranslationReviewEvidenceBatch[] {
  const manifest = manifestObject(value, "manifest", ["schemaVersion", "batches"]);
  if (manifest.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
    invalid("manifest.schemaVersion", "unsupported version");
  }

  const ids = new Set<string>();
  const locations = new Map<string, string>();
  let totalEntries = 0;
  const batches = manifestArray(manifest.batches, "manifest.batches", 0, MAX_BATCHES).map(
    (value, batchIndex) => {
      const at = `manifest.batches[${batchIndex}]`;
      const batch = manifestObject(value, at, ["id", "title", "entries"], ["reviewNote", "runtimeSnapshot"]);
      const id = text(batch.id, `${at}.id`, 100);
      if (!/^[A-Za-z0-9]/.test(id) || /[^A-Za-z0-9_.-]/.test(id) || ids.has(id)) {
        invalid(`${at}.id`, "expected a unique batch identifier");
      }
      ids.add(id);
      const title = text(batch.title, `${at}.title`, 256);
      const reviewNote = Object.hasOwn(batch, "reviewNote")
        ? text(batch.reviewNote, `${at}.reviewNote`, 2_000)
        : undefined;
      let runtimeSnapshot: LocalizationRuntimeReviewSnapshot | undefined;
      if (Object.hasOwn(batch, "runtimeSnapshot")) {
        const snapshot = manifestObject(batch.runtimeSnapshot, `${at}.runtimeSnapshot`, ["packId", "revision", "updatedAt"]);
        if (typeof snapshot.revision !== "number" || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 1) {
          invalid(`${at}.runtimeSnapshot.revision`, "expected a positive revision");
        }
        runtimeSnapshot = Object.freeze({
          packId: text(snapshot.packId, `${at}.runtimeSnapshot.packId`, 256),
          revision: snapshot.revision,
          updatedAt: text(snapshot.updatedAt, `${at}.runtimeSnapshot.updatedAt`, 64),
        });
      }
      const rows = manifestArray(batch.entries, `${at}.entries`, 1, MAX_BATCH_ENTRIES);
      totalEntries += rows.length;
      if (totalEntries > MAX_TOTAL_ENTRIES) {
        invalid(`${at}.entries`, `manifest exceeds ${MAX_TOTAL_ENTRIES} candidates`);
      }
      const entries = rows
        .map((value, entryIndex) => {
          const location = `${at}.entries[${entryIndex}]`;
          const entry = parseCandidate(value, location);
          const key = candidateKey(entry);
          const firstLocation = locations.get(key);
          // One candidate owns a locale/path, even when two batches propose identical text.
          if (firstLocation !== undefined) {
            invalid(location, `duplicate locale/path also present at ${firstLocation}`);
          }
          locations.set(key, location);
          return entry;
        })
        .sort((left, right) => compare(candidateKey(left), candidateKey(right)));
      if (runtimeSnapshot
        ? entries.some((entry) => entry.packagedFingerprint === undefined ||
            normalizeLanguageRegistryLocaleKey(entry.locale) !== normalizeLanguageRegistryLocaleKey(entries[0]!.locale))
        : entries.some((entry) => entry.packagedFingerprint !== undefined)) {
        invalid(at, "runtime entries require one locale and exact packaged fingerprints");
      }
      return Object.freeze({
        id,
        title,
        ...(reviewNote === undefined ? {} : { reviewNote }),
        entries: Object.freeze(entries),
        ...(runtimeSnapshot ? { runtimeSnapshot } : {}),
        evidenceDigest: digestBatch(id, title, reviewNote, entries, runtimeSnapshot),
      });
    },
  );
  return Object.freeze(batches.sort((left, right) => compare(left.id, right.id)));
}

export function loadTranslationReviewEvidence(): readonly TranslationReviewEvidenceBatch[] {
  // src/modules/... and dist/modules/... are equally deep relative to API assets.
  const bytes = readFileSync(MANIFEST_URL);
  if (bytes.length > MAX_MANIFEST_BYTES) {
    invalid("manifest", `asset exceeds ${MAX_MANIFEST_BYTES} bytes`);
  }
  return parseTranslationReviewEvidence(
    JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
  );
}

type RuntimeBatch = Omit<TranslationReviewEvidenceBatch, "evidenceDigest">;
type ApprovalDocument = TranslationReviewApproval & {
  readonly _id: string;
  readonly runtimeBatch?: RuntimeBatch;
};
const memoryApprovals = new Map<string, ApprovalDocument>();

/** Reconstruct only server-computed immutable evidence, never JSON from the approval request. */
export function freezeRuntimeTranslationReview(batch: LocalizationTranslationReviewBatch) {
  if (!batch.runtimeSnapshot) return undefined;
  const { id, title, reviewNote, runtimeSnapshot } = batch;
  const entries = batch.entries.map(({ locale, path, source, target, expectedTarget, operation, previousSource, packagedFingerprint, languageNeutral }) => ({
    locale, path, source, target, expectedTarget, operation, packagedFingerprint,
    ...(previousSource === undefined ? {} : { previousSource }),
    ...(languageNeutral ? { languageNeutral: true as const } : {}),
  }));
  const [verified] = parseTranslationReviewEvidence({
    schemaVersion: 1,
    batches: [{ id, title, entries, runtimeSnapshot, ...(reviewNote === undefined ? {} : { reviewNote }) }],
  });
  if (!verified || verified.evidenceDigest !== batch.evidenceDigest) {
    throw new Error("Runtime evidence changed while recording the review.");
  }
  return verified;
}

function useMemoryApprovals(): boolean {
  return (
    process.env.NODE_TEST_ENV === "true" ||
    process.env.NODE_ENV === "test" ||
    Boolean(process.env.NODE_TEST_CONTEXT) ||
    !isMongoConfigured()
  );
}

export function resetTranslationReviewApprovalsForTests(): void {
  memoryApprovals.clear();
}

function approvalCollection() {
  return getMongoCollection<ApprovalDocument>(MONGO_COLLECTIONS.webUiTranslationReviewApprovals);
}

function immutableApproval(value: TranslationReviewApproval): TranslationReviewApproval {
  const { evidenceDigest, approvedAt, approvedByParticipantId } = value;
  return Object.freeze({ evidenceDigest, approvedAt, approvedByParticipantId });
}

export async function readTranslationReviewApprovals(
  digests: readonly string[],
): Promise<ReadonlyMap<string, TranslationReviewApproval>> {
  const approvals = new Map<string, TranslationReviewApproval>();
  if (!digests.length) return approvals;
  const keys = [...new Set(digests)];
  if (useMemoryApprovals()) {
    for (const key of keys) {
      const approval = memoryApprovals.get(key);
      if (approval) approvals.set(key, immutableApproval(approval));
    }
    return approvals;
  }
  await connectMongoClient();
  const documents = await approvalCollection()
    .find({ _id: { $in: keys } }, { readConcern: { level: "majority" } })
    .toArray();
  for (const doc of documents) {
    if (doc._id !== doc.evidenceDigest) {
      throw new Error("Stored WEB_UI translation review approval does not match its digest.");
    }
    approvals.set(doc._id, immutableApproval(doc));
  }
  return approvals;
}

/** Read the current and immediately previous pack revision; older receipts remain audit records. */
export async function readRuntimeTranslationReviewApprovals(
  pack: Pick<WebUiMessagePackRecord, "packId" | "revision">,
): Promise<readonly { batch: TranslationReviewEvidenceBatch; approval: TranslationReviewApproval }[]> {
  const { packId, revision } = pack;
  // Sequential publication of one approved set advances the pack revision once
  // per bounded batch. Keep receipts readable across that continuation window.
  const oldestRevision = Math.max(1, revision - 256);
  const limit = 512;
  const documents = useMemoryApprovals()
    ? [...memoryApprovals.values()].filter((row) => {
        const snapshot = row.runtimeBatch?.runtimeSnapshot;
        return snapshot?.packId === packId &&
          snapshot.revision >= oldestRevision && snapshot.revision <= revision;
      })
    : await (async () => {
        await connectMongoClient();
        return approvalCollection().find({
          "runtimeBatch.runtimeSnapshot.packId": packId,
          "runtimeBatch.runtimeSnapshot.revision": { $gte: oldestRevision, $lte: revision },
        }, { readConcern: { level: "majority" } }).limit(limit + 1).toArray();
      })();
  if (documents.length > limit) throw new Error("Too many active runtime translation review receipts.");
  return documents.map((doc) => {
    const [batch] = parseTranslationReviewEvidence({ schemaVersion: 1, batches: [doc.runtimeBatch] });
    if (!batch?.runtimeSnapshot || doc._id !== doc.evidenceDigest || batch.evidenceDigest !== doc._id) {
      throw new Error("Stored runtime translation review receipt does not match its evidence.");
    }
    return { batch, approval: immutableApproval(doc) };
  });
}

export async function recordTranslationReviewApproval(
  approval: TranslationReviewApproval,
  runtimeEvidence?: TranslationReviewEvidenceBatch,
): Promise<TranslationReviewApproval> {
  const receipt = immutableApproval(approval);
  const key = receipt.evidenceDigest;
  let runtimeBatch: RuntimeBatch | undefined;
  if (runtimeEvidence) {
    const { evidenceDigest, ...batch } = runtimeEvidence;
    if (!batch.runtimeSnapshot || evidenceDigest !== key) throw new Error("Invalid runtime review receipt.");
    runtimeBatch = batch;
  }
  const document = { ...receipt, ...(runtimeBatch ? { runtimeBatch } : {}) };
  if (useMemoryApprovals()) {
    const existing = memoryApprovals.get(key);
    if (existing) return immutableApproval(existing);
    memoryApprovals.set(key, { ...document, _id: key });
    return receipt;
  }

  await connectMongoClient();
  const collection = approvalCollection();
  const filter = { _id: key };
  let stored: ApprovalDocument | null;
  try {
    stored = await collection.findOneAndUpdate(
      filter,
      { $setOnInsert: document },
      { upsert: true, returnDocument: "after", writeConcern: { w: "majority" } },
    );
  } catch (error) {
    if (!(error instanceof MongoServerError && error.code === 11000)) throw error;
    // A concurrent upsert may have won the unique _id. Never replace its receipt.
    stored = await collection.findOne(filter, { readConcern: { level: "majority" } });
    if (!stored) throw error;
  }
  if (!stored || stored.evidenceDigest !== key) {
    throw new Error("Stored WEB_UI translation review approval does not match its digest.");
  }
  return immutableApproval(stored);
}
