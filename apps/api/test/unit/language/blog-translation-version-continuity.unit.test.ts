/**
 * HU-LOC-INT-03 — Blog translation identity follows title, excerpt, and body.
 * Metadata stamps may change without moving a row whose prose is different.
 */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import type { TranslatedContentRecord } from "@hu/types";

import { preserveBlogTranslationsForUnchangedProse } from "../../../src/modules/language/blog-translation-version-continuity.js";
import { buildBlogPostTranslatableSource } from "../../../src/modules/language/content-translation-blog-source.js";
import {
  findContentTranslation,
  upsertContentTranslation,
} from "../../../src/modules/language/persistence/content-translation.repository.js";
import { resetContentTranslationMemoryStoreForTests } from "../../../src/modules/language/persistence/content-translation.memory.store.js";

function post(input: {
  readonly title: string;
  readonly excerpt: string;
  readonly content: string;
  readonly updatedAt: string;
  readonly publishedVersion: number;
}) {
  return {
    postId: "post-1",
    title: input.title,
    excerpt: input.excerpt,
    content: input.content,
    updatedAt: input.updatedAt,
    publishedVersion: input.publishedVersion,
    originalLanguage: "en",
    authorParticipantId: "author-1",
    status: "published",
  };
}

function row(sourceVersion: string, title: string, kind: TranslatedContentRecord["translationKind"] = "machine"): TranslatedContentRecord {
  const now = "2026-12-01T00:00:00.000Z";
  return {
    translationId: `tr-${sourceVersion}-${kind}`,
    sourceKind: "blog_post",
    sourceRecordId: "post-1",
    sourceVersion,
    sourceLanguage: "en",
    targetLanguage: "uk",
    translatedContent: { title, excerpt: "уривок", content: "<p>тіло</p>" },
    translationProvider: "gemini",
    translationKind: kind,
    createdAt: now,
    updatedAt: now,
    stale: false,
    freshness: "current",
  };
}

describe("HU-LOC-INT-03 blog translation version continuity", () => {
  beforeEach(() => {
    process.env.CONTENT_TRANSLATION_PERSISTENCE = "memory";
    resetContentTranslationMemoryStoreForTests();
  });

  it("keeps a current translation when only publication metadata changes", async () => {
    const before = post({
      title: "Title",
      excerpt: "Excerpt",
      content: "<p>Body</p>",
      updatedAt: "2026-12-01T00:00:00.000Z",
      publishedVersion: 1,
    });
    const after = post({
      title: "Title",
      excerpt: "Excerpt",
      content: "<p>Body</p>",
      updatedAt: "2026-12-01T02:00:00.000Z",
      publishedVersion: 2,
    });
    const previousVersion = buildBlogPostTranslatableSource(before).sourceVersion;
    const nextVersion = buildBlogPostTranslatableSource(after).sourceVersion;
    assert.notEqual(previousVersion, nextVersion);
    await upsertContentTranslation(row(previousVersion, "Заголовок", "human"));
    await upsertContentTranslation(row("v-older", "старе", "machine"));

    const result = await preserveBlogTranslationsForUnchangedProse({ before, after });
    assert.equal(result.reassigned, 1);
    const moved = await findContentTranslation({
      sourceKind: "blog_post",
      sourceRecordId: "post-1",
      sourceVersion: nextVersion,
      targetLanguage: "uk",
    });
    assert.equal(moved?.translatedContent.title, "Заголовок");
    assert.equal(moved?.translationKind, "human");
    const older = await findContentTranslation({
      sourceKind: "blog_post",
      sourceRecordId: "post-1",
      sourceVersion: "v-older",
      targetLanguage: "uk",
    });
    assert.equal(older?.translatedContent.title, "старе");
  });

  it("leaves the current translation in place when title, excerpt, or body changes", async () => {
    const before = post({
      title: "Title",
      excerpt: "Excerpt",
      content: "<p>Body</p>",
      updatedAt: "2026-12-01T00:00:00.000Z",
      publishedVersion: 1,
    });
    const after = post({
      title: "Title",
      excerpt: "Excerpt",
      content: "<p>Changed body</p>",
      updatedAt: "2026-12-01T02:00:00.000Z",
      publishedVersion: 2,
    });
    const previousVersion = buildBlogPostTranslatableSource(before).sourceVersion;
    await upsertContentTranslation(row(previousVersion, "Заголовок"));

    const result = await preserveBlogTranslationsForUnchangedProse({ before, after });
    assert.equal(result.reassigned, 0);
    const kept = await findContentTranslation({
      sourceKind: "blog_post",
      sourceRecordId: "post-1",
      sourceVersion: previousVersion,
      targetLanguage: "uk",
    });
    assert.equal(kept?.translatedContent.title, "Заголовок");
    assert.notEqual(
      buildBlogPostTranslatableSource(after).sourceVersion,
      previousVersion,
    );
  });
});
