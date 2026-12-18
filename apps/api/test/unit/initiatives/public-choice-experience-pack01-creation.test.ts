import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  validateCreateInitiativeDraftInput,
  validateInitiativeForPublication,
  validateSaveInitiativeDraftInput,
} from "../../../src/modules/initiatives/initiative.validators.js";
import type { Initiative } from "@hu/types";

import {
  createInitiativeDraft,
  publishInitiative,
  republishInitiative,
  saveInitiativeDraft,
  updatePublishedInitiative,
} from "../../../src/modules/initiatives/initiative.service.js";
import { deleteInitiative } from "../../../src/modules/initiatives/initiative.store.js";
import { listProjectedInitiativeCards } from "../../../src/modules/initiatives/initiative-projection.store.js";
import {
  createParticipationArea,
  deleteParticipationAreasByParticipantIdForTests,
} from "../../../src/modules/participation-area/participation-area.store.js";

process.env.INITIATIVE_PERSISTENCE = "memory";
process.env.PARTICIPATION_AREA_PERSISTENCE = "memory";

function baseInitiative(overrides: Partial<Initiative> = {}): Initiative {
  return {
    initiativeId: "initiative-pc-1",
    stewardId: "participant-1",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    title: "City Election",
    description: "Public choice description",
    status: "draft",
    lifecyclePhase: "draft",
    lifecycleProfile: "PUBLIC_CHOICE",
    visibility: { policy: "public" },
    metadata: {
      category: "",
      tags: [],
      region: "",
      language: "en",
      countrySlug: "us",
      communitySlug: "",
      participationScope: "country",
      activityArea: "",
    },
    revisions: [],
    contributions: [],
    ...overrides,
  } as Initiative;
}

describe("Public Choice Experience Pack 01 — creation validation", () => {
  it("STANDARD still requires Activity area on create", () => {
    assert.throws(
      () =>
        validateCreateInitiativeDraftInput({
          title: "Standard",
          description: "Desc",
          lifecycleProfile: "STANDARD",
        }),
      /Activity area/i,
    );
  });

  it("PUBLIC_CHOICE requires Country and allows missing Activity area", () => {
    assert.throws(
      () =>
        validateCreateInitiativeDraftInput({
          title: "Election",
          description: "Desc",
          lifecycleProfile: "PUBLIC_CHOICE",
        }),
      /Country is required for Public Choice/,
    );

    const created = validateCreateInitiativeDraftInput({
      title: "Election",
      description: "Desc",
      lifecycleProfile: "PUBLIC_CHOICE",
      countrySlug: "ca",
      participationScope: "country",
    });

    assert.equal(created.lifecycleProfile, "PUBLIC_CHOICE");
    assert.equal(created.countrySlug, "ca");
    assert.equal(created.activityArea, undefined);
  });

  it("PUBLIC_CHOICE publication rejects missing Country and skips Activity area", () => {
    assert.throws(
      () =>
        validateInitiativeForPublication(
          baseInitiative({
            metadata: {
              category: "",
              tags: [],
              region: "",
              language: "en",
              communitySlug: "",
              participationScope: "country",
              activityArea: "",
            },
          }),
        ),
      /Country is required for Public Choice/,
    );

    assert.doesNotThrow(() => validateInitiativeForPublication(baseInitiative()));
  });

  it("only World relaxes the Public Choice country requirement", () => {
    const base = { title: "Election", description: "Desc", lifecycleProfile: "PUBLIC_CHOICE" };
    for (const participationScope of ["community", "region", "country", undefined]) {
      assert.throws(
        () => validateCreateInitiativeDraftInput({ ...base, participationScope }),
        /Country is required for Public Choice/,
      );
    }

    const regional = validateCreateInitiativeDraftInput({
      ...base, participationScope: "region", countrySlug: "US", regionSlug: "CA",
    });
    assert.equal(regional.regionSlug, "CA");
    const world = validateCreateInitiativeDraftInput({ ...base, participationScope: "world" });
    assert.equal(world.participationScope, "world");
    assert.equal(world.countrySlug, undefined);
    assert.equal(world.regionSlug, undefined);
    assert.doesNotThrow(() => validateInitiativeForPublication(baseInitiative({
      metadata: { ...baseInitiative().metadata, countrySlug: undefined, participationScope: "world" },
    })));
  });

  it("creates, edits, publishes and republishes World without inheriting the steward's geography", () => {
    const steward = { participantId: "02b-world-steward" };
    createParticipationArea({
      participantId: steward.participantId,
      countrySlug: "US",
      regionSlug: "CA",
      communitySlug: "affiliation-fixture",
      verificationStatus: "verified",
    });
    const draft = createInitiativeDraft(steward, validateCreateInitiativeDraftInput({
      title: "World election",
      description: "Original text",
      lifecycleProfile: "PUBLIC_CHOICE",
      participationScope: "world",
    }));
    try {
      const patch = validateSaveInitiativeDraftInput({ participationScope: "world", description: "Edited" });
      assert.equal(saveInitiativeDraft(steward, draft.initiativeId, patch).description, "Edited");
      assert.throws(
        () => saveInitiativeDraft(steward, draft.initiativeId, { participationScope: "country" }),
        /Country is required for Public Choice/,
      );

      const published = publishInitiative(steward, draft.initiativeId);
      assert.equal(published.lifecyclePhase, "projected");
      assert.equal(published.metadata.participationScope, "world");
      assert.equal(published.metadata.countrySlug, undefined);
      assert.equal(published.metadata.regionSlug, undefined);
      assert.equal(published.metadata.communitySlug, "");
      assert.throws(
        () => updatePublishedInitiative(steward, draft.initiativeId, { participationScope: "region" }),
        /Country is required for Public Choice/,
      );
      assert.throws(
        () => updatePublishedInitiative({ participantId: "02b-not-steward" }, draft.initiativeId, patch),
        /do not have access to this initiative/i,
      );
      assert.equal(republishInitiative(steward, draft.initiativeId, patch).metadata.countrySlug, undefined);
      assert.throws(
        () => republishInitiative(steward, draft.initiativeId, { participationScope: "country" }),
        /Country is required for Public Choice/,
      );
    } finally {
      deleteInitiative(draft.initiativeId);
      deleteParticipationAreasByParticipantIdForTests(steward.participantId);
    }
  });

  it("retains affiliation while removing a formerly local public card on switching to World", () => {
    const steward = { participantId: "02b-local-steward" };
    const draft = createInitiativeDraft(steward, validateCreateInitiativeDraftInput({
      title: "Local election",
      description: "Local now, World later",
      lifecycleProfile: "PUBLIC_CHOICE",
      participationScope: "community",
      countrySlug: "US",
      regionSlug: "CA",
      communitySlug: "02b-local-affiliation",
    }));
    const listedLocally = () => listProjectedInitiativeCards("02b-local-affiliation")
      .some((card) => card.initiativeId === draft.initiativeId);
    try {
      const published = publishInitiative(steward, draft.initiativeId);
      assert.equal(listedLocally(), true);
      const world = updatePublishedInitiative(steward, draft.initiativeId, { participationScope: "world" });
      assert.equal(world.metadata.countrySlug, published.metadata.countrySlug);
      assert.equal(world.metadata.regionSlug, published.metadata.regionSlug);
      assert.equal(world.metadata.communitySlug, published.metadata.communitySlug);
      assert.equal(listedLocally(), false);
      republishInitiative(steward, draft.initiativeId, { participationScope: "community" });
      assert.equal(listedLocally(), true);
    } finally {
      updatePublishedInitiative(steward, draft.initiativeId, { participationScope: "world" });
      deleteInitiative(draft.initiativeId);
    }
  });
});
