import assert from "node:assert/strict";
import { it } from "node:test";

import {
  loadTranslationReviewEvidence,
  parseTranslationReviewEvidence,
  readTranslationReviewApprovals,
  recordTranslationReviewApproval,
  resetTranslationReviewApprovalsForTests,
  type TranslationReviewCandidate,
} from "../../../src/modules/web-ui-message-packs/translation-review-evidence.js";

const insert = {
  locale: "zh-Hant",
  path: "example.new-copy",
  operation: "insert",
  source: "Hello {name}",
  expectedTarget: null,
  target: "您好 {name}",
} satisfies TranslationReviewCandidate;
const replace = {
  ...insert,
  path: "example.oldCopy",
  operation: "replace",
  previousSource: "Old text",
  expectedTarget: "舊文",
} satisfies TranslationReviewCandidate;
const confirm = {
  ...replace,
  path: "example.sameCopy",
  operation: "confirm",
  expectedTarget: replace.target,
} satisfies TranslationReviewCandidate;

const batch = (id: string, ...entries: unknown[]) => ({ id, title: "English updates", entries });
const manifest = (...batches: unknown[]) => ({ schemaVersion: 1, batches });

it("loads packaged candidates without trusting the working directory", () => {
  const batches = loadTranslationReviewEvidence();
  assert.ok(batches.length > 0);
  assert.ok(batches.every(({ evidenceDigest }) => /^[0-9a-f]{64}$/.test(evidenceDigest)));
});

it("canonicalizes order while preserving exact candidate text and Registry casing", () => {
  const first = parseTranslationReviewEvidence(
    manifest(batch("b", confirm, insert), batch("a", replace)),
  );
  const second = parseTranslationReviewEvidence(
    manifest(batch("a", replace), batch("b", insert, confirm)),
  );
  assert.deepEqual(first, second);
  assert.deepEqual(
    first.map(({ id }) => id),
    ["a", "b"],
  );
  assert.deepEqual(first[1]?.entries, [insert, confirm]);
  assert.ok(Object.isFrozen(first[1]?.entries[0]));
});

it("binds the digest to the exact reviewed tuple, id, and title", () => {
  const base = batch("id", replace);
  const [original] = parseTranslationReviewEvidence(manifest(base));
  assert.ok(original);
  const variations = [
    { ...base, id: "another-id" },
    { ...base, title: "Another title" },
    batch("id", { ...replace, locale: "zh-hant" }),
    batch("id", { ...replace, path: insert.path }),
    batch("id", { ...replace, source: `${replace.source} ` }),
    batch("id", { ...replace, previousSource: "Different old text" }),
    batch("id", { ...replace, expectedTarget: "不同的舊文" }),
    batch("id", { ...replace, target: "新文" }),
    batch("id", { ...replace, operation: "confirm", expectedTarget: replace.target }),
    batch("id", { ...replace, operation: "insert", expectedTarget: null }),
  ];
  for (const variation of variations) {
    assert.notEqual(
      parseTranslationReviewEvidence(manifest(variation))[0]?.evidenceDigest,
      original.evidenceDigest,
    );
  }
});

it("rejects approval or unknown fields, unsafe paths, and bad operation preconditions", () => {
  const valid = batch("id", insert);
  for (const record of [
    { ...manifest(valid), schemaVersion: 2 },
    { ...manifest(valid), approved: true },
    manifest({ ...valid, evidenceDigest: "injected" }),
    manifest(batch("id", { ...insert, approvedByParticipantId: "injected" })),
    manifest(batch("id", { ...insert, previousSource: null })),
    manifest(batch("id", { ...insert, expectedTarget: "Already here" })),
    manifest(batch("id", { ...confirm, expectedTarget: null })),
    manifest(batch("id", { ...confirm, target: "不同" })),
    manifest(batch("id", { ...replace, expectedTarget: replace.target })),
    manifest(batch("id", { ...replace, expectedTarget: null })),
    manifest(batch("id", { ...insert, locale: "zh_Hant" })),
    ...[
      "example.__proto__.value",
      "example.constructor",
      "example.prototype",
      "example..path",
      "example[0]",
      "example/path",
      "example.path\n",
    ].map((path) => manifest(batch("id", { ...insert, path }))),
  ]) {
    assert.throws(
      () => parseTranslationReviewEvidence(record),
      /Invalid WEB_UI translation review evidence/,
    );
  }
});

it("rejects conflicting locale/path entries within and across batches using Registry matching", () => {
  const conflict = { ...insert, locale: "zh-hant", target: "不同" };
  assert.throws(
    () => parseTranslationReviewEvidence(manifest(batch("id", insert, conflict))),
    /duplicate locale\/path/,
  );
  assert.throws(
    () => parseTranslationReviewEvidence(manifest(batch("one", insert), batch("two", conflict))),
    /duplicate locale\/path/,
  );
  assert.throws(
    () => parseTranslationReviewEvidence(manifest(batch("id", insert), batch("id", replace))),
    /unique batch identifier/,
  );
});

it("bounds counts and payload sizes", () => {
  assert.throws(() => parseTranslationReviewEvidence(manifest(batch("empty"))), /1 to 250 items/);
  assert.throws(
    () => parseTranslationReviewEvidence(manifest(batch("many", ...Array(251).fill(insert)))),
    /1 to 250 items/,
  );
  assert.throws(
    () => parseTranslationReviewEvidence({ schemaVersion: 1, batches: Array(101) }),
    /0 to 100 items/,
  );
  assert.throws(
    () => parseTranslationReviewEvidence(manifest({ ...batch("sparse"), entries: Array(1) })),
    /expected a JSON array item/,
  );
  assert.throws(
    () =>
      parseTranslationReviewEvidence(
        manifest(batch("long", { ...insert, target: "x".repeat(8193) })),
      ),
    /characters/,
  );
});

it("retains the first immutable approval under concurrent retry without connecting to Mongo", async (t) => {
  // An inherited connection URI must never be used by a node:test process.
  const originalUri = process.env.MONGODB_URI;
  process.env.MONGODB_URI = "invalid-mongo-uri-for-memory-only-test";
  t.after(() => {
    if (originalUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = originalUri;
    resetTranslationReviewApprovalsForTests();
  });
  resetTranslationReviewApprovalsForTests();
  const evidence = parseTranslationReviewEvidence(
    manifest(batch("id", insert), batch("new", replace)),
  );
  const first = evidence[0]!;
  const second = evidence[1]!;
  const original = {
    evidenceDigest: first.evidenceDigest,
    approvedAt: "2026-12-23T00:00:00.000Z",
    approvedByParticipantId: "first-admin",
  };
  const later = {
    ...original,
    approvedAt: "2026-12-24T00:00:00.000Z",
    approvedByParticipantId: "later-admin",
  };
  assert.equal((await readTranslationReviewApprovals([first.evidenceDigest])).size, 0);
  const results = await Promise.all([
    recordTranslationReviewApproval(original),
    recordTranslationReviewApproval(later),
  ]);
  assert.deepEqual(results, [original, original]);
  assert.ok(Object.isFrozen(results[0]));
  original.approvedByParticipantId = "mutated-input";
  const read = await readTranslationReviewApprovals([
    first.evidenceDigest,
    second.evidenceDigest,
    first.evidenceDigest,
  ]);
  assert.equal(read.size, 1);
  assert.equal(read.get(first.evidenceDigest)?.approvedByParticipantId, "first-admin");
  resetTranslationReviewApprovalsForTests();
  assert.equal((await readTranslationReviewApprovals([first.evidenceDigest])).size, 0);
});
