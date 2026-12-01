/**
 * HU-LOC-INT-06 — version continuity must not replace a newer translation.
 */
process.env.CONTENT_TRANSLATION_PERSISTENCE = "memory";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import {
  enqueueSerializedContentTranslationWork,
  findContentTranslation,
  reassignContentTranslationSourceVersion,
  resetSerializedContentTranslationWorkForTests,
  settleSerializedContentTranslationWork,
  upsertContentTranslation,
} from "../../../src/modules/language/persistence/content-translation.repository.js";
import { resetContentTranslationMemoryStoreForTests } from "../../../src/modules/language/persistence/content-translation.memory.store.js";

afterEach(() => {
  resetContentTranslationMemoryStoreForTests();
  resetSerializedContentTranslationWorkForTests();
});

function row(input: {
  readonly id: string;
  readonly version: string;
  readonly title: string;
  readonly kind: "human" | "author-approved" | "machine";
}) {
  return {
    translationId: input.id,
    sourceKind: "initiative" as const,
    sourceRecordId: "initiative-1",
    sourceVersion: input.version,
    sourceLanguage: "en" as const,
    targetLanguage: "uk" as const,
    translatedContent: { title: input.title, description: input.title },
    translationProvider: input.kind === "machine" ? "gemini" : "human",
    translationKind: input.kind,
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    stale: false,
    freshness: "current" as const,
  };
}

describe("content translation version continuity", () => {
  it("keeps a newer translation when an older row targets the same version", async () => {
    await upsertContentTranslation(
      row({ id: "older", version: "v1", title: "Затверджений", kind: "human" }),
    );
    await upsertContentTranslation(
      row({ id: "newer", version: "v2", title: "Новіший", kind: "machine" }),
    );
    const moved = await reassignContentTranslationSourceVersion({
      sourceKind: "initiative",
      sourceRecordId: "initiative-1",
      fromSourceVersion: "v1",
      toSourceVersion: "v2",
    });
    assert.equal(moved, 0);
    const newer = await findContentTranslation({
      sourceKind: "initiative",
      sourceRecordId: "initiative-1",
      sourceVersion: "v2",
      targetLanguage: "uk",
    });
    const older = await findContentTranslation({
      sourceKind: "initiative",
      sourceRecordId: "initiative-1",
      sourceVersion: "v1",
      targetLanguage: "uk",
    });
    assert.equal((newer?.translatedContent as { title: string }).title, "Новіший");
    assert.equal((older?.translatedContent as { title: string }).title, "Затверджений");
    assert.equal(older?.translationKind, "human");
  });

  it("moves one version forward and a second move is idempotent", async () => {
    await upsertContentTranslation(
      row({ id: "approved", version: "v1", title: "Затверджений", kind: "author-approved" }),
    );
    const first = await reassignContentTranslationSourceVersion({
      sourceKind: "initiative",
      sourceRecordId: "initiative-1",
      fromSourceVersion: "v1",
      toSourceVersion: "v2",
    });
    const second = await reassignContentTranslationSourceVersion({
      sourceKind: "initiative",
      sourceRecordId: "initiative-1",
      fromSourceVersion: "v2",
      toSourceVersion: "v3",
    });
    const repeat = await reassignContentTranslationSourceVersion({
      sourceKind: "initiative",
      sourceRecordId: "initiative-1",
      fromSourceVersion: "v2",
      toSourceVersion: "v3",
    });
    assert.equal(first, 1);
    assert.equal(second, 1);
    assert.equal(repeat, 0);
    const current = await findContentTranslation({
      sourceKind: "initiative",
      sourceRecordId: "initiative-1",
      sourceVersion: "v3",
      targetLanguage: "uk",
    });
    assert.equal(current?.translationKind, "author-approved");
    assert.equal((current?.translatedContent as { title: string }).title, "Затверджений");
  });

  it("runs a later version move after the earlier move for the same source", async () => {
    const order: string[] = [];
    const first = enqueueSerializedContentTranslationWork("initiative", "initiative-1", async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      order.push("first");
      return 1;
    });
    const second = enqueueSerializedContentTranslationWork("initiative", "initiative-1", async () => {
      order.push("second");
      return 1;
    });
    await settleSerializedContentTranslationWork("initiative", "initiative-1");
    assert.deepEqual(order, ["first", "second"]);
    assert.equal(await first, 1);
    assert.equal(await second, 1);
  });
});
