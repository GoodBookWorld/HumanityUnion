import type { ClientSession, Filter } from "mongodb";

import {
  BLOG_AUTHOR_APPLICATION_ACTIVE_STATUSES,
  type BlogAuthorApplication,
  type BlogCapabilityGrant,
  type BlogCategoryId,
  type BlogExternalCover,
  type BlogExternalVideo,
  type BlogPost,
  type BlogPostStatus,
} from "@hu/types";

import { MONGO_COLLECTIONS } from "../../../infrastructure/mongodb/mongo-collections.js";
import { isMongoConfigured } from "../../../infrastructure/mongodb/mongo-config.js";
import { connectMongoClient } from "../../../infrastructure/mongodb/mongo-connection.js";
import { getMongoCollection } from "../../../infrastructure/mongodb/mongo-database.js";
import { DRAFT_DISCARD_BLOCKING_HISTORY } from "../blog-draft-discard.js";
import { BlogPersistenceError, BlogPersistenceUnavailableError } from "../blog.errors.js";
import {
  fromBlogAuthorApplicationMongoDocument,
  fromBlogCapabilityGrantMongoDocument,
  fromBlogPostMongoDocument,
  toBlogAuthorApplicationMongoDocument,
  toBlogCapabilityGrantMongoDocument,
  toBlogPostMongoDocument,
  type BlogAuthorApplicationMongoDocument,
  type BlogCapabilityGrantMongoDocument,
  type BlogPostMongoDocument,
} from "./blog.mongo-document.js";

export interface RepositorySessionOptions {
  session?: ClientSession;
}

async function ensureBlogMongoReady(): Promise<void> {
  if (!isMongoConfigured()) {
    throw new BlogPersistenceUnavailableError();
  }

  await connectMongoClient();
}

/**
 * Explicit test seam for callers that must run the real Blog draft/submit
 * functions without a Mongo client. Production never enables it.
 */
let blogMemoryForTests: {
  posts: Map<string, BlogPost>;
  grants: Map<string, BlogCapabilityGrant>;
} | null = null;

export function enableBlogMemoryPersistenceForTests(): void {
  if (process.env.NODE_TEST_ENV !== "true") {
    throw new Error("Blog memory persistence is available only when NODE_TEST_ENV=true.");
  }
  blogMemoryForTests = { posts: new Map(), grants: new Map() };
}

export function resetBlogMemoryPersistenceForTests(): void {
  enableBlogMemoryPersistenceForTests();
}

export function disableBlogMemoryPersistenceForTests(): void {
  if (process.env.NODE_TEST_ENV !== "true") {
    throw new Error("Blog memory persistence is available only when NODE_TEST_ENV=true.");
  }
  blogMemoryForTests = null;
}

export function listBlogMemoryPostsForTests(): readonly BlogPost[] {
  if (process.env.NODE_TEST_ENV !== "true" || !blogMemoryForTests) {
    throw new Error("Blog memory persistence is not enabled.");
  }
  return [...blogMemoryForTests.posts.values()];
}

function blogMemory(): NonNullable<typeof blogMemoryForTests> | null {
  return blogMemoryForTests;
}

export function isBlogMemoryPersistenceEnabled(): boolean {
  return blogMemoryForTests !== null;
}

export function snapshotBlogMemoryPosts(): BlogPost[] {
  if (!blogMemoryForTests) {
    return [];
  }
  return [...blogMemoryForTests.posts.values()].map((post) => structuredClone(post));
}

export function restoreBlogMemoryPosts(posts: readonly BlogPost[]): void {
  if (!blogMemoryForTests) {
    return;
  }
  blogMemoryForTests.posts.clear();
  for (const post of posts) {
    blogMemoryForTests.posts.set(post.postId, structuredClone(post));
  }
}

function postsCollection() {
  return getMongoCollection<BlogPostMongoDocument>(MONGO_COLLECTIONS.blogPosts);
}

function grantsCollection() {
  return getMongoCollection<BlogCapabilityGrantMongoDocument>(MONGO_COLLECTIONS.blogCapabilityGrants);
}

function applicationsCollection() {
  return getMongoCollection<BlogAuthorApplicationMongoDocument>(
    MONGO_COLLECTIONS.blogAuthorApplications,
  );
}

export async function insertBlogPost(
  post: BlogPost,
  options: RepositorySessionOptions = {},
): Promise<BlogPost> {
  const memory = blogMemory();
  if (memory) {
    memory.posts.set(post.postId, { ...post });
    return post;
  }

  await ensureBlogMongoReady();

  try {
    await postsCollection().insertOne(toBlogPostMongoDocument(post), { session: options.session });
    return post;
  } catch (error) {
    throw new BlogPersistenceError("Failed to insert Blog post.", error);
  }
}

/**
 * Marks the post as the parent of an Integrity Media delivery inside the
 * caller's transaction. A missing post returns false and must abort that
 * transaction before the delivery row stores the post id.
 */
export async function claimBlogPostForArticleDelivery(input: {
  postId: string;
  publicationId: string;
  session?: ClientSession;
}): Promise<boolean> {
  const memory = blogMemory();
  if (memory) {
    return memory.posts.has(input.postId);
  }

  await ensureBlogMongoReady();
  const result = await postsCollection().updateOne(
    { postId: input.postId },
    { $set: { integrityMediaPublicationId: input.publicationId } },
    input.session ? { session: input.session } : {},
  );
  return result.matchedCount === 1;
}

export async function replaceBlogPost(
  post: BlogPost,
  options: RepositorySessionOptions = {},
): Promise<BlogPost> {
  const memory = blogMemory();
  if (memory) {
    memory.posts.set(post.postId, { ...post });
    return post;
  }

  await ensureBlogMongoReady();

  try {
    const result = await postsCollection().replaceOne(
      { postId: post.postId },
      toBlogPostMongoDocument(post),
      { session: options.session },
    );

    if (result.matchedCount === 0) {
      throw new BlogPersistenceError(`Blog post ${post.postId} not found for replace.`);
    }

    return post;
  } catch (error) {
    if (error instanceof BlogPersistenceError) {
      throw error;
    }
    throw new BlogPersistenceError("Failed to replace Blog post.", error);
  }
}

/**
 * Writes syndicated title, excerpt, sanitized HTML, and the edit timestamp.
 * Optionally replaces the partner cover or video. An omitted video leaves the
 * stored video in place. Null removes it. Does not change publication id, slug,
 * author, category, uploaded cover, status, or published version.
 */
export async function updateSyndicatedBlogArticleContent(input: {
  postId: string;
  title: string;
  excerpt: string;
  content: string;
  safetyOutcome: BlogPost["safetyOutcome"];
  updatedAt: string;
  externalCover?: BlogExternalCover;
  externalVideo?: BlogExternalVideo | null;
}): Promise<BlogPost> {
  const memory = blogMemory();
  if (memory) {
    const post = memory.posts.get(input.postId);
    if (!post) {
      throw new BlogPersistenceError(`Blog post ${input.postId} not found for syndicated update.`);
    }
    let next: BlogPost = {
      ...post,
      title: input.title,
      excerpt: input.excerpt,
      content: input.content,
      safetyOutcome: input.safetyOutcome,
      updatedAt: input.updatedAt,
      ...(input.externalCover
        ? { externalCover: { source: input.externalCover.source, url: input.externalCover.url } }
        : {}),
    };
    next = applyExternalVideoField(next, input.externalVideo);
    memory.posts.set(input.postId, next);
    const { preserveBlogTranslationsForUnchangedProse } = await import(
      "../../language/blog-translation-version-continuity.js"
    );
    await preserveBlogTranslationsForUnchangedProse({ before: post, after: next });
    return { ...next };
  }

  const previous = await findBlogPostById(input.postId);
  await ensureBlogMongoReady();
  try {
    const update = syndicatedContentUpdate(input);
    const result = await postsCollection().updateOne(
      { postId: input.postId },
      update,
    );
    if (result.matchedCount === 0) {
      throw new BlogPersistenceError(`Blog post ${input.postId} not found for syndicated update.`);
    }
  } catch (error) {
    if (error instanceof BlogPersistenceError) {
      throw error;
    }
    throw new BlogPersistenceError("Failed to update syndicated Blog article.", error);
  }

  const updated = await findBlogPostById(input.postId);
  if (!updated) {
    throw new BlogPersistenceError(`Blog post ${input.postId} not found after syndicated update.`);
  }
  if (previous) {
    const { preserveBlogTranslationsForUnchangedProse } = await import(
      "../../language/blog-translation-version-continuity.js"
    );
    await preserveBlogTranslationsForUnchangedProse({ before: previous, after: updated });
  }
  return updated;
}

/**
 * Writes only the partner cover. Does not change body, title, author,
 * category, status, published version, or publication events.
 */
export async function updateBlogPostExternalCover(
  postId: string,
  externalCover: BlogExternalCover,
): Promise<void> {
  const memory = blogMemory();
  if (memory) {
    const post = memory.posts.get(postId);
    if (!post) {
      throw new BlogPersistenceError(`Blog post ${postId} not found for cover update.`);
    }
    memory.posts.set(postId, {
      ...post,
      externalCover: { source: externalCover.source, url: externalCover.url },
    });
    return;
  }

  await ensureBlogMongoReady();
  try {
    const result = await postsCollection().updateOne(
      { postId },
      {
        $set: {
          externalCover: { source: externalCover.source, url: externalCover.url },
        },
      },
    );
    if (result.matchedCount === 0) {
      throw new BlogPersistenceError(`Blog post ${postId} not found for cover update.`);
    }
  } catch (error) {
    if (error instanceof BlogPersistenceError) {
      throw error;
    }
    throw new BlogPersistenceError("Failed to update Blog external cover.", error);
  }
}

/**
 * Writes only the partner video identity. Null removes it. Does not change
 * body, title, author, category, status, or publication events.
 */
export async function updateBlogPostExternalVideo(
  postId: string,
  externalVideo: BlogExternalVideo | null,
): Promise<void> {
  const memory = blogMemory();
  if (memory) {
    const post = memory.posts.get(postId);
    if (!post) {
      throw new BlogPersistenceError(`Blog post ${postId} not found for video update.`);
    }
    memory.posts.set(postId, applyExternalVideoField(post, externalVideo));
    return;
  }

  await ensureBlogMongoReady();
  try {
    const result = await postsCollection().updateOne(
      { postId },
      externalVideo
        ? {
            $set: {
              externalVideo: {
                source: externalVideo.source,
                provider: externalVideo.provider,
                providerVideoId: externalVideo.providerVideoId,
              },
            },
          }
        : { $unset: { externalVideo: "" } },
    );
    if (result.matchedCount === 0) {
      throw new BlogPersistenceError(`Blog post ${postId} not found for video update.`);
    }
  } catch (error) {
    if (error instanceof BlogPersistenceError) {
      throw error;
    }
    throw new BlogPersistenceError("Failed to update Blog external video.", error);
  }
}

function applyExternalVideoField(
  post: BlogPost,
  externalVideo: BlogExternalVideo | null | undefined,
): BlogPost {
  if (externalVideo === undefined) {
    return post;
  }
  if (externalVideo === null) {
    const { externalVideo: _removed, ...rest } = post;
    return rest;
  }
  return {
    ...post,
    externalVideo: {
      source: externalVideo.source,
      provider: externalVideo.provider,
      providerVideoId: externalVideo.providerVideoId,
    },
  };
}

function syndicatedContentUpdate(input: {
  title: string;
  excerpt: string;
  content: string;
  safetyOutcome: BlogPost["safetyOutcome"];
  updatedAt: string;
  externalCover?: BlogExternalCover;
  externalVideo?: BlogExternalVideo | null;
}): { $set: Record<string, unknown>; $unset?: { externalVideo: "" } } {
  const $set: Record<string, unknown> = {
    title: input.title,
    excerpt: input.excerpt,
    content: input.content,
    safetyOutcome: input.safetyOutcome,
    updatedAt: input.updatedAt,
    ...(input.externalCover
      ? {
          externalCover: {
            source: input.externalCover.source,
            url: input.externalCover.url,
          },
        }
      : {}),
  };
  if (input.externalVideo) {
    $set.externalVideo = {
      source: input.externalVideo.source,
      provider: input.externalVideo.provider,
      providerVideoId: input.externalVideo.providerVideoId,
    };
    return { $set };
  }
  if (input.externalVideo === null) {
    return { $set, $unset: { externalVideo: "" } };
  }
  return { $set };
}

export async function deleteBlogPostsByIds(
  postIds: readonly string[],
  options: RepositorySessionOptions = {},
): Promise<number> {
  if (postIds.length === 0) {
    return 0;
  }
  if (options.session) {
    const result = await postsCollection().deleteMany(
      { postId: { $in: [...postIds] } },
      { session: options.session },
    );
    return result.deletedCount;
  }
  const memory = blogMemory();
  if (memory) {
    let removed = 0;
    for (const postId of postIds) {
      if (memory.posts.delete(postId)) {
        removed += 1;
      }
    }
    return removed;
  }
  await ensureBlogMongoReady();
  const result = await postsCollection().deleteMany({ postId: { $in: [...postIds] } });
  return result.deletedCount;
}

function neverPublishedDraftMatches(
  post: BlogPost,
  input: { postId: string; authorParticipantId: string; expectedUpdatedAt: string },
): boolean {
  if (post.postId !== input.postId || post.authorParticipantId !== input.authorParticipantId) {
    return false;
  }
  if (post.status !== "draft" || post.publishedVersion !== 0 || post.updatedAt !== input.expectedUpdatedAt) {
    return false;
  }
  if (post.administrativelyBlocked === true) {
    return false;
  }
  if (post.externalCover?.source === "integrity-media" || post.externalVideo?.source === "integrity-media") {
    return false;
  }
  return !(post.editorialHistory ?? []).some((entry) =>
    DRAFT_DISCARD_BLOCKING_HISTORY.includes(entry.action),
  );
}

/**
 * Deletes one owned never-published draft only when every eligibility field
 * still matches. A missing publishedVersion does not match publishedVersion: 0.
 */
export async function deleteNeverPublishedOwnedDraft(input: {
  postId: string;
  authorParticipantId: string;
  expectedUpdatedAt: string;
  session?: ClientSession;
}): Promise<boolean> {
  const memory = blogMemory();
  if (memory) {
    const post = memory.posts.get(input.postId);
    if (!post || !neverPublishedDraftMatches(post, input)) {
      return false;
    }
    memory.posts.delete(input.postId);
    return true;
  }

  await ensureBlogMongoReady();
  const result = await postsCollection().deleteOne(
    {
      postId: input.postId,
      authorParticipantId: input.authorParticipantId,
      status: "draft",
      publishedVersion: 0,
      updatedAt: input.expectedUpdatedAt,
      administrativelyBlocked: { $ne: true },
      "externalCover.source": { $ne: "integrity-media" },
      "externalVideo.source": { $ne: "integrity-media" },
      integrityMediaPublicationId: { $exists: false },
      "editorialHistory.action": { $nin: [...DRAFT_DISCARD_BLOCKING_HISTORY] },
    },
    input.session ? { session: input.session } : {},
  );
  return result.deletedCount === 1;
}

export async function findBlogPostById(
  postId: string,
  options: RepositorySessionOptions = {},
): Promise<BlogPost | null> {
  const memory = blogMemory();
  if (memory) {
    const post = memory.posts.get(postId);
    return post ? { ...post } : null;
  }

  await ensureBlogMongoReady();
  const doc = await postsCollection().findOne(
    { postId },
    options.session ? { session: options.session } : {},
  );
  return doc ? fromBlogPostMongoDocument(doc) : null;
}

export async function findBlogPostBySlug(slug: string): Promise<BlogPost | null> {
  await ensureBlogMongoReady();
  const doc = await postsCollection().findOne({ slug });
  return doc ? fromBlogPostMongoDocument(doc) : null;
}

export async function blogSlugExists(slug: string, excludePostId?: string): Promise<boolean> {
  const memory = blogMemory();
  if (memory) {
    for (const post of memory.posts.values()) {
      if (post.slug === slug && post.postId !== excludePostId) {
        return true;
      }
    }
    return false;
  }

  await ensureBlogMongoReady();
  const filter: Record<string, unknown> = { slug };
  if (excludePostId) {
    filter.postId = { $ne: excludePostId };
  }
  const count = await postsCollection().countDocuments(filter, { limit: 1 });
  return count > 0;
}

export async function listPublishedBlogPosts(input: {
  limit: number;
  offset: number;
  categoryId?: BlogCategoryId;
  q?: string;
}): Promise<{ items: BlogPost[]; total: number }> {
  await ensureBlogMongoReady();

  const filter: Record<string, unknown> = {
    status: "published" as BlogPostStatus,
    administrativelyBlocked: { $ne: true },
    publishedAt: { $lte: new Date().toISOString() },
  };

  if (input.categoryId) {
    filter.categoryId = input.categoryId;
  }

  if (input.q?.trim()) {
    const q = input.q.trim();
    filter.$or = [
      { title: { $regex: q, $options: "i" } },
      { excerpt: { $regex: q, $options: "i" } },
      { tags: { $elemMatch: { $regex: q, $options: "i" } } },
    ];
  }

  const [total, docs] = await Promise.all([
    postsCollection().countDocuments(filter),
    postsCollection()
      .find(filter)
      .sort({ publishedAt: -1, updatedAt: -1 })
      .skip(input.offset)
      .limit(input.limit)
      .toArray(),
  ]);

  return {
    total,
    items: docs.map(fromBlogPostMongoDocument),
  };
}

/**
 * Public author publications use the same visibility predicates as
 * `listPublishedBlogPosts`, plus the profile subject's authorParticipantId.
 *
 * `blog_posts_author_updated_at` supports the author equality. Status,
 * publishedAt, and the block flag stay residual predicates. The page is at
 * most 20 documents and the existence check is one `findOne`, so a new
 * compound index is not required for this bounded read.
 */
export interface PublicAuthorPublicationRecord {
  postId: string;
  slug: string;
  title: string;
  publishedAt: string;
  categoryId: BlogPost["categoryId"];
  coverMedia: BlogPost["coverMedia"];
  externalCover?: BlogPost["externalCover"];
}

function isPubliclyVisibleAuthorPublication(
  post: BlogPost,
  authorParticipantId: string,
  nowIso: string,
): boolean {
  return (
    post.authorParticipantId === authorParticipantId &&
    post.status === "published" &&
    post.administrativelyBlocked !== true &&
    typeof post.publishedAt === "string" &&
    post.publishedAt <= nowIso
  );
}

function publicAuthorPublicationMongoFilter(
  authorParticipantId: string,
  nowIso: string,
): Record<string, unknown> {
  return {
    authorParticipantId,
    status: "published" as BlogPostStatus,
    administrativelyBlocked: { $ne: true },
    publishedAt: { $lte: nowIso, $type: "string" },
  };
}

function toPublicAuthorPublicationRecord(post: {
  postId: string;
  slug: string;
  title: string;
  publishedAt?: string;
  categoryId: BlogPost["categoryId"];
  coverMedia: BlogPost["coverMedia"];
  externalCover?: BlogPost["externalCover"];
}): PublicAuthorPublicationRecord | null {
  if (typeof post.publishedAt !== "string" || !post.postId || !post.slug) {
    return null;
  }
  return {
    postId: post.postId,
    slug: post.slug,
    title: post.title,
    publishedAt: post.publishedAt,
    categoryId: post.categoryId,
    coverMedia: post.coverMedia ?? null,
    ...(post.externalCover ? { externalCover: post.externalCover } : {}),
  };
}

export async function publicAuthorHasVisiblePublications(
  authorParticipantId: string,
): Promise<boolean> {
  const authorId = authorParticipantId.trim();
  if (!authorId) {
    return false;
  }
  const nowIso = new Date().toISOString();
  const memory = blogMemory();
  if (memory) {
    for (const post of memory.posts.values()) {
      if (isPubliclyVisibleAuthorPublication(post, authorId, nowIso)) {
        return true;
      }
    }
    return false;
  }
  if (!isMongoConfigured()) {
    return false;
  }

  await ensureBlogMongoReady();
  const doc = await postsCollection().findOne(publicAuthorPublicationMongoFilter(authorId, nowIso), {
    projection: { _id: 1 },
  });
  return doc !== null;
}

export async function listPublicAuthorPublicationRecords(input: {
  authorParticipantId: string;
  limit: number;
  offset: number;
}): Promise<{ items: PublicAuthorPublicationRecord[]; hasMore: boolean }> {
  const authorId = input.authorParticipantId.trim();
  const nowIso = new Date().toISOString();
  if (!authorId) {
    return { items: [], hasMore: false };
  }

  const memory = blogMemory();
  if (memory) {
    const visible = [...memory.posts.values()]
      .filter((post) => isPubliclyVisibleAuthorPublication(post, authorId, nowIso))
      .sort((left, right) => {
        const byDate = (right.publishedAt ?? "").localeCompare(left.publishedAt ?? "");
        if (byDate !== 0) {
          return byDate;
        }
        return left.postId.localeCompare(right.postId);
      });
    const page = visible.slice(input.offset, input.offset + input.limit + 1);
    const items = page
      .slice(0, input.limit)
      .map((post) => toPublicAuthorPublicationRecord(post))
      .filter((post): post is PublicAuthorPublicationRecord => post !== null);
    return { items, hasMore: page.length > input.limit };
  }

  await ensureBlogMongoReady();
  const docs = await postsCollection()
    .find(publicAuthorPublicationMongoFilter(authorId, nowIso), {
      projection: {
        _id: 0,
        postId: 1,
        slug: 1,
        title: 1,
        publishedAt: 1,
        categoryId: 1,
        coverMedia: 1,
        externalCover: 1,
      },
    })
    .sort({ publishedAt: -1, postId: 1 })
    .skip(input.offset)
    .limit(input.limit + 1)
    .toArray();
  const items = docs
    .slice(0, input.limit)
    .map((doc) => toPublicAuthorPublicationRecord(doc))
    .filter((post): post is PublicAuthorPublicationRecord => post !== null);
  return { items, hasMore: docs.length > input.limit };
}

/** Pack 14D — single aggregation of eligible public posts by categoryId. */
export async function aggregatePublishedBlogPostCountsByCategory(): Promise<
  ReadonlyArray<{ categoryId: BlogCategoryId; count: number }>
> {
  await ensureBlogMongoReady();
  const now = new Date().toISOString();
  const rows = await postsCollection()
    .aggregate<{ _id: BlogCategoryId; count: number }>([
      {
        $match: {
          status: "published",
          administrativelyBlocked: { $ne: true },
          publishedAt: { $lte: now },
        },
      },
      { $group: { _id: "$categoryId", count: { $sum: 1 } } },
    ])
    .toArray();

  return rows.map((row) => ({
    categoryId: row._id,
    count: row.count,
  }));
}

export async function listPublishedBlogPostsForSearch(): Promise<BlogPost[]> {
  await ensureBlogMongoReady();
  const now = new Date().toISOString();
  const docs = await postsCollection()
    .find({
      status: "published",
      administrativelyBlocked: { $ne: true },
      publishedAt: { $lte: now },
    })
    .sort({ publishedAt: -1 })
    .limit(500)
    .toArray();
  return docs.map(fromBlogPostMongoDocument);
}

/** Publishing Workspace Pack 05 — Author-owned posts (optional status filter). */
export async function listBlogPostsByAuthor(input: {
  authorParticipantId: string;
  status?: BlogPostStatus;
  limit: number;
  offset: number;
  sortByPublicationDate?: boolean;
}): Promise<{ items: BlogPost[]; total: number }> {
  await ensureBlogMongoReady();

  const filter: Record<string, unknown> = {
    authorParticipantId: input.authorParticipantId,
  };

  if (input.status) {
    filter.status = input.status;
  }

  const [total, docs] = await Promise.all([
    postsCollection().countDocuments(filter),
    input.sortByPublicationDate
      ? postsCollection()
          .find(filter)
          .sort({ publishedAt: -1, updatedAt: -1 })
          .skip(input.offset)
          .limit(input.limit)
          .toArray()
      : postsCollection()
          .find(filter)
          .sort({ updatedAt: -1 })
          .skip(input.offset)
          .limit(input.limit)
          .toArray(),
  ]);

  return {
    total,
    items: docs.map(fromBlogPostMongoDocument),
  };
}

/** Editorial Review Pack 06 — cross-author queue (oldest submitted first). */
export async function listBlogPostsForEditorialQueue(input: {
  status: BlogPostStatus;
  limit: number;
  offset: number;
}): Promise<{ items: BlogPost[]; total: number }> {
  await ensureBlogMongoReady();

  const filter: Record<string, unknown> = { status: input.status };

  const [total, docs] = await Promise.all([
    postsCollection().countDocuments(filter),
    postsCollection()
      .find(filter)
      .sort({ submittedAt: 1, updatedAt: 1 })
      .skip(input.offset)
      .limit(input.limit)
      .toArray(),
  ]);

  return {
    total,
    items: docs.map(fromBlogPostMongoDocument),
  };
}

export async function upsertBlogCapabilityGrant(
  grant: BlogCapabilityGrant,
  options: RepositorySessionOptions = {},
): Promise<BlogCapabilityGrant> {
  const memory = blogMemory();
  if (memory) {
    memory.grants.set(grant.participantId, {
      ...grant,
      capabilities: [...grant.capabilities],
    });
    return grant;
  }

  await ensureBlogMongoReady();

  await grantsCollection().replaceOne(
    { participantId: grant.participantId },
    toBlogCapabilityGrantMongoDocument(grant),
    { upsert: true, session: options.session },
  );

  return grant;
}

export async function findBlogCapabilityGrant(
  participantId: string,
  options: RepositorySessionOptions = {},
): Promise<BlogCapabilityGrant | null> {
  const memory = blogMemory();
  if (memory) {
    const grant = memory.grants.get(participantId);
    return grant ? { ...grant, capabilities: [...grant.capabilities] } : null;
  }

  await ensureBlogMongoReady();
  const doc = await grantsCollection().findOne(
    { participantId },
    options.session ? { session: options.session } : {},
  );
  return doc ? fromBlogCapabilityGrantMongoDocument(doc) : null;
}

/**
 * Count distinct Participants who hold Author or Trusted Author capability
 * via `blog_capability_grants` (one grant document per participant).
 * Returns 0 when Mongo blog persistence is not configured.
 */
export async function countParticipantsWithBlogAuthorCapability(): Promise<number> {
  if (!isMongoConfigured()) {
    return 0;
  }

  await ensureBlogMongoReady();

  return grantsCollection().countDocuments({
    capabilities: { $in: ["author", "trusted_author"] },
  });
}

export async function insertBlogAuthorApplication(
  application: BlogAuthorApplication,
  options: RepositorySessionOptions = {},
): Promise<BlogAuthorApplication> {
  await ensureBlogMongoReady();
  await applicationsCollection().insertOne(toBlogAuthorApplicationMongoDocument(application), {
    session: options.session,
  });
  return application;
}

/** Active = submitted | under_review | changes_requested (and legacy Mongo `pending`). */
export async function findActiveBlogAuthorApplication(
  participantId: string,
): Promise<BlogAuthorApplication | null> {
  await ensureBlogMongoReady();
  // Legacy Pack 02 stored status "pending"; typed union excludes it, so cast the filter.
  const filter = {
    participantId,
    status: { $in: [...BLOG_AUTHOR_APPLICATION_ACTIVE_STATUSES, "pending"] },
  } as Filter<BlogAuthorApplicationMongoDocument>;
  const doc = await applicationsCollection().findOne(filter);
  return doc ? fromBlogAuthorApplicationMongoDocument(doc) : null;
}

/**
 * Pack 14A — Admin pending-review queue (canonical, notification-independent).
 * Includes legacy Mongo status `pending` (mapped to submitted on read).
 */
export async function listPendingBlogAuthorApplications(input?: {
  limit?: number;
  offset?: number;
}): Promise<{ items: BlogAuthorApplication[]; total: number }> {
  await ensureBlogMongoReady();
  const limit = Math.min(Math.max(input?.limit ?? 50, 1), 100);
  const offset = Math.max(input?.offset ?? 0, 0);
  const filter = {
    status: { $in: ["submitted", "under_review", "pending"] },
  } as Filter<BlogAuthorApplicationMongoDocument>;

  const [total, docs] = await Promise.all([
    applicationsCollection().countDocuments(filter),
    applicationsCollection()
      .find(filter)
      .sort({ createdAt: 1 })
      .skip(offset)
      .limit(limit)
      .toArray(),
  ]);

  return {
    total,
    items: docs.map(fromBlogAuthorApplicationMongoDocument),
  };
}

/** @deprecated Pack 02 name — use findActiveBlogAuthorApplication. */
export async function findPendingBlogAuthorApplication(
  participantId: string,
): Promise<BlogAuthorApplication | null> {
  return findActiveBlogAuthorApplication(participantId);
}

export async function findBlogAuthorApplicationById(
  applicationId: string,
): Promise<BlogAuthorApplication | null> {
  await ensureBlogMongoReady();
  const doc = await applicationsCollection().findOne({ applicationId });
  return doc ? fromBlogAuthorApplicationMongoDocument(doc) : null;
}

export async function findLatestBlogAuthorApplication(
  participantId: string,
): Promise<BlogAuthorApplication | null> {
  await ensureBlogMongoReady();
  const doc = await applicationsCollection().findOne(
    { participantId },
    { sort: { updatedAt: -1 } },
  );
  return doc ? fromBlogAuthorApplicationMongoDocument(doc) : null;
}

export async function replaceBlogAuthorApplication(
  application: BlogAuthorApplication,
  options: RepositorySessionOptions = {},
): Promise<BlogAuthorApplication> {
  await ensureBlogMongoReady();
  await applicationsCollection().replaceOne(
    { applicationId: application.applicationId },
    toBlogAuthorApplicationMongoDocument(application),
    { session: options.session, upsert: false },
  );
  return application;
}

export async function deleteBlogPostsByAuthorPrefixForTests(prefix: string): Promise<void> {
  if (!isMongoConfigured()) {
    return;
  }

  await ensureBlogMongoReady();
  await postsCollection().deleteMany({
    authorParticipantId: { $regex: `^${escapeRegex(prefix)}` },
  });
  await postsCollection().deleteMany({
    title: { $regex: escapeRegex(prefix), $options: "i" },
  });
}

export async function deleteBlogCapabilityGrantsByParticipantIdsForTests(
  participantIds: readonly string[],
): Promise<void> {
  if (!isMongoConfigured() || participantIds.length === 0) {
    return;
  }

  await ensureBlogMongoReady();
  await grantsCollection().deleteMany({ participantId: { $in: [...participantIds] } });
  await applicationsCollection().deleteMany({ participantId: { $in: [...participantIds] } });
}

/** Pack 13B — list Author/Trusted Author capability grants (accepted Author authority). */
export async function listBlogAuthorCapabilityGrants(input: {
  status?: "active" | "blocked" | "all";
}): Promise<{ items: BlogCapabilityGrant[]; activeCount: number; blockedCount: number }> {
  await ensureBlogMongoReady();

  const authorMatch: Record<string, unknown> = {
    capabilities: { $in: ["author", "trusted_author"] },
  };

  const status = input.status ?? "all";
  if (status === "blocked") {
    authorMatch.administrativelyBlocked = true;
  } else if (status === "active") {
    authorMatch.administrativelyBlocked = { $ne: true };
  }

  const [activeCount, blockedCount, docs] = await Promise.all([
    grantsCollection().countDocuments({
      capabilities: { $in: ["author", "trusted_author"] },
      administrativelyBlocked: { $ne: true },
    }),
    grantsCollection().countDocuments({
      capabilities: { $in: ["author", "trusted_author"] },
      administrativelyBlocked: true,
    }),
    grantsCollection().find(authorMatch).sort({ updatedAt: -1 }).toArray(),
  ]);

  return {
    items: docs.map(fromBlogCapabilityGrantMongoDocument),
    activeCount,
    blockedCount,
  };
}

export async function countBlogPostsByAuthorParticipantId(
  authorParticipantId: string,
): Promise<number> {
  await ensureBlogMongoReady();
  return postsCollection().countDocuments({ authorParticipantId });
}

export async function findLatestPublishedAtForAuthor(
  authorParticipantId: string,
): Promise<string | undefined> {
  await ensureBlogMongoReady();
  const doc = await postsCollection().findOne(
    { authorParticipantId, status: "published" },
    { sort: { publishedAt: -1 }, projection: { publishedAt: 1 } },
  );
  return typeof doc?.publishedAt === "string" ? doc.publishedAt : undefined;
}

export async function findApprovedAuthorApplicationAcceptedAt(
  participantId: string,
): Promise<string | undefined> {
  await ensureBlogMongoReady();
  const doc = await applicationsCollection().findOne(
    { participantId, status: "approved" },
    { sort: { decidedAt: -1, updatedAt: -1 } },
  );
  if (!doc) {
    return undefined;
  }
  return doc.decidedAt ?? doc.updatedAt ?? doc.createdAt;
}

function publicationMatchesAdminDirectory(
  post: BlogPost,
  input: {
    statusFilter?:
      | "all"
      | "draft"
      | "scheduled"
      | "published"
      | "blocked"
      | "submitted_for_review"
      | "archived";
    q?: string;
    authorParticipantId?: string;
  },
): boolean {
  const authorParticipantId = input.authorParticipantId?.trim();
  if (authorParticipantId && post.authorParticipantId !== authorParticipantId) {
    return false;
  }

  const statusFilter = input.statusFilter ?? "all";
  const blocked = post.administrativelyBlocked === true;
  if (statusFilter === "blocked") {
    if (!blocked) {
      return false;
    }
  } else if (statusFilter === "scheduled") {
    if (post.status !== "scheduled" || blocked) {
      return false;
    }
  } else if (statusFilter !== "all") {
    if (post.status !== statusFilter || blocked) {
      return false;
    }
  }

  const query = input.q?.trim();
  if (!query) {
    return true;
  }
  const pattern = new RegExp(escapeRegex(query), "i");
  return (
    pattern.test(post.title) ||
    pattern.test(post.authorDisplayNameSnapshot) ||
    pattern.test(post.categoryId) ||
    post.tags.some((tag) => pattern.test(tag))
  );
}

/** Pack 13B — Admin Publications directory (includes blocked; status ≠ block). */
export async function listAdminBlogPublications(input: {
  statusFilter?:
    | "all"
    | "draft"
    | "scheduled"
    | "published"
    | "blocked"
    | "submitted_for_review"
    | "archived";
  q?: string;
  authorParticipantId?: string;
  limit: number;
  offset: number;
}): Promise<{ items: BlogPost[]; total: number }> {
  const memory = blogMemory();
  if (memory) {
    const items = [...memory.posts.values()]
      .filter((post) => publicationMatchesAdminDirectory(post, input))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    return {
      total: items.length,
      items: items.slice(input.offset, input.offset + input.limit),
    };
  }

  await ensureBlogMongoReady();

  const filter: Record<string, unknown> = {};
  const statusFilter = input.statusFilter ?? "all";
  const authorParticipantId = input.authorParticipantId?.trim();
  if (authorParticipantId) {
    filter.authorParticipantId = authorParticipantId;
  }

  if (statusFilter === "blocked") {
    filter.administrativelyBlocked = true;
  } else if (statusFilter === "scheduled") {
    filter.status = "scheduled";
    filter.administrativelyBlocked = { $ne: true };
  } else if (statusFilter !== "all") {
    filter.status = statusFilter;
    filter.administrativelyBlocked = { $ne: true };
  }

  if (input.q?.trim()) {
    const q = escapeRegex(input.q.trim());
    filter.$or = [
      { title: { $regex: q, $options: "i" } },
      { authorDisplayNameSnapshot: { $regex: q, $options: "i" } },
      { categoryId: { $regex: q, $options: "i" } },
      { tags: { $elemMatch: { $regex: q, $options: "i" } } },
    ];
  }

  const [total, docs] = await Promise.all([
    postsCollection().countDocuments(filter),
    postsCollection()
      .find(filter)
      .sort({ updatedAt: -1 })
      .skip(input.offset)
      .limit(input.limit)
      .toArray(),
  ]);

  return {
    total,
    items: docs.map(fromBlogPostMongoDocument),
  };
}

export async function deleteBlogPostsByIdsForTests(postIds: readonly string[]): Promise<void> {
  if (!isMongoConfigured() || postIds.length === 0) {
    return;
  }
  await ensureBlogMongoReady();
  await postsCollection().deleteMany({ postId: { $in: [...postIds] } });
}

/** Pack 13C — due scheduled posts awaiting auto-release. */
export async function listDueScheduledBlogPosts(input: {
  nowIso: string;
  limit?: number;
}): Promise<BlogPost[]> {
  const memory = blogMemory();
  if (memory) {
    return [...memory.posts.values()]
      .filter(
        (post) =>
          post.status === "scheduled" &&
          typeof post.publishedAt === "string" &&
          post.publishedAt <= input.nowIso &&
          post.administrativelyBlocked !== true,
      )
      .sort((left, right) => (left.publishedAt ?? "").localeCompare(right.publishedAt ?? ""))
      .slice(0, input.limit ?? 100)
      .map((post) => ({ ...post }));
  }

  await ensureBlogMongoReady();
  const docs = await postsCollection()
    .find({
      status: "scheduled",
      publishedAt: { $lte: input.nowIso },
      administrativelyBlocked: { $ne: true },
    })
    .sort({ publishedAt: 1 })
    .limit(input.limit ?? 100)
    .toArray();
  return docs.map(fromBlogPostMongoDocument);
}

/** Pack 13D — latest visible public post per author (blocked/scheduled excluded). */
export async function listLatestPublicBlogPostsByAuthor(input?: {
  limitAuthors?: number;
}): Promise<
  Array<{
    authorParticipantId: string;
    authorDisplayNameSnapshot: string;
    postId: string;
    slug: string;
    title: string;
    publishedAt: string;
  }>
> {
  await ensureBlogMongoReady();
  const now = new Date().toISOString();
  const limitAuthors = Math.min(Math.max(input?.limitAuthors ?? 40, 1), 100);

  const rows = await postsCollection()
    .aggregate<{
      _id: string;
      authorDisplayNameSnapshot: string;
      postId: string;
      slug: string;
      title: string;
      publishedAt: string;
    }>([
      {
        $match: {
          status: "published" as BlogPostStatus,
          administrativelyBlocked: { $ne: true },
          publishedAt: { $lte: now, $type: "string" },
        },
      },
      { $sort: { publishedAt: -1 } },
      {
        $group: {
          _id: "$authorParticipantId",
          authorDisplayNameSnapshot: { $first: "$authorDisplayNameSnapshot" },
          postId: { $first: "$postId" },
          slug: { $first: "$slug" },
          title: { $first: "$title" },
          publishedAt: { $first: "$publishedAt" },
        },
      },
      { $sort: { publishedAt: -1 } },
      { $limit: limitAuthors },
    ])
    .toArray();

  return rows.map((row) => ({
    authorParticipantId: row._id,
    authorDisplayNameSnapshot: row.authorDisplayNameSnapshot,
    postId: row.postId,
    slug: row.slug,
    title: row.title,
    publishedAt: row.publishedAt,
  }));
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
