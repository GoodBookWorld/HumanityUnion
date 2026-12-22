import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import express from "express";
import type { Initiative, PublicInitiativeProjection, PublicSocialImage, SeoPageOverridePublicView } from "@hu/types";

import { lockExplicitIsolatedMongoTestConfig } from "../../../src/infrastructure/mongodb/explicit-isolated-mongo-test.js";
import { connectMongoClient, disconnectMongoClient } from "../../../src/infrastructure/mongodb/mongo-connection.js";
import { setFindAuthUserByIdForTests } from "../../../src/modules/auth/auth-user.repository.js";
import { createInitiative, updateInitiative } from "../../../src/modules/initiatives/initiative.store.js";
import publicInitiativeRouter from "../../../src/modules/initiatives/public-initiative.routes.js";
import { publicSeoPageOverridesRouter } from "../../../src/modules/seo-page-overrides/public-seo-page-overrides.routes.js";
import {
  getAdminSeoPageOverride,
  upsertAdminSeoPageOverride,
} from "../../../src/modules/seo-page-overrides/seo-page-overrides.service.js";
import { resolveSocialPreviewTasks } from "../../../src/modules/social-preview/social-preview-lifecycle.js";
import { readPreparedSocialPreview, savePreparedSocialPreview } from "../../../src/modules/social-preview/social-preview.repository.js";
import { resolveInitiativeSocialPreviewSource } from "../../../src/modules/social-preview/social-preview-source.js";

const source = "https://media.fixture.invalid/initiatives/original.webp";
const replacement = "https://media.fixture.invalid/initiatives/replacement.png";
const prepared: PublicSocialImage = {
  url: "https://media.fixture.invalid/initiatives/social-previews/v1/first.jpg",
  width: 1200, height: 630, mimeType: "image/jpeg",
};
const updatedImage: PublicSocialImage = { ...prepared, url: prepared.url.replace("first", "replacement") };

function initiative(input: Partial<Initiative> = {}): Initiative {
  const now = new Date().toISOString();
  return {
    initiativeId: `initiative-${randomUUID()}`, stewardId: "social-preview-fixture",
    createdAt: now, updatedAt: now, title: "Test initiative", description: "Test public description",
    lifecyclePhase: "projected", status: "discussion", visibility: { policy: "public" },
    metadata: {
      category: "", tags: [], region: "", language: "en", activityArea: "", communitySlug: "",
      imageUrl: source,
    },
    revisions: [], contributions: [], timeline: [],
    ...input,
  };
}

describe("initiative social preview public projection", () => {
  let mongo: MongoMemoryServer | undefined;
  let server: ReturnType<ReturnType<typeof express>["listen"]> | undefined;
  let origin: string;

  before(async () => {
    process.env.NODE_TEST_ENV = "true";
    mongo = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
    lockExplicitIsolatedMongoTestConfig({
      uri: mongo.getUri(),
      database: `hu_test_social_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
    });
    await connectMongoClient();
    const app = express();
    app.use("/api/v1/public/initiatives", publicInitiativeRouter);
    app.use("/api/v1/public/seo/page-overrides", publicSeoPageOverridesRouter);
    await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
    origin = `http://127.0.0.1:${(server?.address() as AddressInfo).port}/api/v1/public`;
  });

  after(async () => {
    if (server) await new Promise<void>((resolve, reject) => server!.close((error) =>
      error ? reject(error) : resolve()));
    await disconnectMongoClient();
    await mongo?.stop();
  });

  async function get(row: Initiative): Promise<PublicInitiativeProjection> {
    const response = await fetch(`${origin}/initiatives/${row.initiativeId}`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    return (await response.json() as { data: PublicInitiativeProjection }).data;
  }

  it("only exposes the current prepared cover and atomically deduplicates descriptor records", async () => {
    const standard = createInitiative(initiative());
    const election = createInitiative(initiative({ lifecycleProfile: "PUBLIC_CHOICE" }));
    await Promise.all([
      savePreparedSocialPreview(source, { image: prepared, kind: "derivative" }),
      savePreparedSocialPreview(source, { image: prepared, kind: "derivative" }),
    ]);
    assert.deepEqual((await readPreparedSocialPreview(source))?.image, prepared);
    assert.equal((await get(standard)).lifecycleProfile, "STANDARD");
    assert.deepEqual((await get(election)).socialImage, prepared);

    updateInitiative(election.initiativeId, { metadata: { ...election.metadata, imageUrl: replacement } });
    assert.equal((await get(election)).socialImage, undefined);
    await savePreparedSocialPreview(replacement, { image: updatedImage, kind: "derivative" });
    assert.deepEqual((await get(election)).socialImage, updatedImage);
    assert.equal((await get(standard)).metadata.imageUrl, source);
    assert.deepEqual((await get(standard)).socialImage, prepared);
  });

  it("requires a public, projected, unblocked initiative before reading or scheduling a preview", async () => {
    for (const input of [
      { visibility: { policy: "steward_only" } },
      { lifecyclePhase: "draft" },
      { administrativelyBlocked: true },
    ] satisfies Partial<Initiative>[]) {
      const row = createInitiative(initiative(input));
      assert.equal((await fetch(`${origin}/initiatives/${row.initiativeId}`)).status, 404);
      assert.deepEqual(resolveSocialPreviewTasks(row, "all", replacement), []);
    }
    assert.deepEqual(resolveSocialPreviewTasks(initiative(), "all", source), [source]);
  });

  it("gates the whole public initiative SEO override while preserving admin edits and prepared social images", async () => {
    const actorUserId = "seo-override-admin";
    setFindAuthUserByIdForTests(async (userId) => userId === actorUserId ? {
      userId, memberId: "seo-admin-participant", email: "seo-admin@example.test",
      displayName: "SEO admin", passwordHash: "", role: "admin", status: "active",
      emailVerificationStatus: "verified", createdAt: "2026-01-01", updatedAt: "2026-01-01",
    } : null);

    async function read(family: string, entityKey: string): Promise<SeoPageOverridePublicView | null> {
      const response = await fetch(`${origin}/seo/page-overrides/${family}/${entityKey}`);
      assert.equal(response.status, 200);
      return (await response.json() as { data: SeoPageOverridePublicView | null }).data;
    }

    try {
      const eligible = createInitiative(initiative());
      const overrideSource = "https://media.fixture.invalid/initiatives/seo-override.png";
      const image = { ...prepared, url: prepared.url.replace("first", "seo-override") };
      await savePreparedSocialPreview(overrideSource, { image, kind: "derivative" });

      const fields = {
        seoTitle: "Community initiative",
        seoDescription: "A public description",
        socialTitle: "Social title",
        socialDescription: "Social description",
        socialImageUrl: overrideSource,
      };
      const saved = await upsertAdminSeoPageOverride({
        actorUserId, family: "initiative", entityKey: eligible.initiativeId,
        canonicalPath: `/initiatives/public/${eligible.initiativeId}`, fields,
      });
      assert.deepEqual(await read("initiative", eligible.initiativeId), { ...saved, socialImage: image });
      assert.deepEqual(saved.fields, fields);

      const nonPublic = [
        { lifecyclePhase: "draft" },
        { lifecyclePhase: "published" },
        { lifecyclePhase: "archived" },
        { visibility: { policy: "steward_only" } },
        { administrativelyBlocked: true },
      ] satisfies Partial<Initiative>[];
      const ids = [
        ...nonPublic.map((input) => createInitiative(initiative(input)).initiativeId),
        initiative().initiativeId,
      ];
      for (const [index, entityKey] of ids.entries()) {
        const hiddenFields = index % 2 === 0 ? { seoTitle: fields.seoTitle } : fields;
        const hidden = await upsertAdminSeoPageOverride({
          actorUserId, family: "initiative", entityKey,
          canonicalPath: `/initiatives/public/${entityKey}`, fields: hiddenFields,
        });
        assert.deepEqual(hidden.fields, hiddenFields);
        assert.equal(await read("initiative", entityKey), null);
      }

      updateInitiative(eligible.initiativeId, { administrativelyBlocked: true });
      assert.equal(await read("initiative", eligible.initiativeId), null);
      assert.deepEqual(await getAdminSeoPageOverride({
        actorUserId, family: "initiative", entityKey: eligible.initiativeId,
      }), saved);

      const support = await upsertAdminSeoPageOverride({
        actorUserId, family: "support", entityKey: "support", canonicalPath: "/support", fields,
      });
      assert.deepEqual(await read("support", "support"), support);
    } finally {
      setFindAuthUserByIdForTests(null);
    }
  });

  it("only uses an approved video thumbnail, never a provider page or a pending upload", () => {
    const video = {
      url: "https://www.youtube.com/watch?v=fixture",
      type: "video_external", verificationStatus: "approved",
    } as const;
    assert.equal(resolveInitiativeSocialPreviewSource({ coverMedia: video }), undefined);
    assert.equal(resolveInitiativeSocialPreviewSource({ coverMedia: { ...video, thumbnailUrl: source } }), source);
    assert.equal(resolveInitiativeSocialPreviewSource({
      imageUrl: source, coverMedia: { type: "image", url: source, verificationStatus: "pending" },
    }), undefined);
  });
});
