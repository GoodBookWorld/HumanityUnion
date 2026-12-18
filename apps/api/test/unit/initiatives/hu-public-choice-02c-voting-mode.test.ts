import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

process.env.NODE_ENV = "test";
process.env.NODE_TEST_ENV = "true";
process.env.INITIATIVE_PERSISTENCE = "memory";
process.env.INITIATIVE_VERSION_REVISION_PERSISTENCE = "memory";

const { InitiativeBallotModeError } = await import(
  "../../../src/modules/initiatives/initiative-ballot-mode.js"
);
const {
  validateCreateInitiativeDraftInput,
  validateSaveInitiativeDraftInput,
} = await import("../../../src/modules/initiatives/initiative.validators.js");
const {
  archiveInitiative,
  createInitiativeDraft,
  publishInitiative,
  republishInitiative,
  saveInitiativeDraft,
  updateManagedInitiative,
  updatePublishedInitiative,
} = await import("../../../src/modules/initiatives/initiative.service.js");
const { deleteInitiative, getInitiativeById, updateInitiative } = await import(
  "../../../src/modules/initiatives/initiative.store.js"
);

const owner = { participantId: "hu-public-choice-02c-author" };
const stranger = { participantId: "hu-public-choice-02c-stranger" };
const choiceInput = {
  title: "World election",
  description: "Choose candidates.",
  lifecycleProfile: "PUBLIC_CHOICE",
  participationScope: "world",
};
const single = "SELECT_ONE_CANDIDATE";
const multiple = "SELECT_MULTIPLE_CANDIDATES";
const legacy = "SUPPORT_OPPOSE";
const locked = { name: "Error", code: "INITIATIVE_BALLOT_MODE_LOCKED", status: 409 };
const invalid = { name: "Error", code: "INITIATIVE_BALLOT_MODE_INVALID", status: 400 };
const records = new Set<string>();

function createChoice(input: Record<string, unknown> = {}) {
  const initiative = createInitiativeDraft(owner, validateCreateInitiativeDraftInput({
    ...choiceInput,
    ...input,
  }));
  records.add(initiative.initiativeId);
  return initiative;
}

afterEach(() => {
  for (const id of records) deleteInitiative(id);
  records.clear();
});

describe("HU-PUBLIC-CHOICE-02C initiative voting mode", () => {
  it("defaults to one candidate, and persists the multiple-candidate opt-in without geography", () => {
    const defaultDraft = createChoice();
    assert.equal(defaultDraft.metadata.ballotMode, single);
    deleteInitiative(defaultDraft.initiativeId);
    const optedIn = createChoice({ ballotMode: multiple });
    assert.equal(getInitiativeById(optedIn.initiativeId)?.metadata.ballotMode, multiple);
    assert.equal(optedIn.metadata.participationScope, "world");
    assert.equal(optedIn.metadata.countrySlug, undefined);
  });

  it("rejects malformed or legacy creation and non-Public Choice selection", () => {
    for (const ballotMode of [legacy, "unsupported", null, "", [], 42]) {
      assert.throws(() => validateCreateInitiativeDraftInput({ ...choiceInput, ballotMode }), invalid);
    }
    for (const ballotMode of ["unsupported", null, "", [], 42]) {
      assert.throws(() => validateSaveInitiativeDraftInput({ ballotMode }), invalid);
    }
    const standardInput = {
      ...choiceInput,
      lifecycleProfile: "STANDARD",
      activityArea: "Education",
    };
    assert.throws(() => validateCreateInitiativeDraftInput({ ...standardInput, ballotMode: multiple }), invalid);
    const standard = createChoice(standardInput);
    assert.equal(standard.metadata.ballotMode, undefined);
    assert.throws(() => saveInitiativeDraft(owner, standard.initiativeId, { ballotMode: multiple }), invalid);
    assert.throws(
      () => createInitiativeDraft(owner, { ...validateCreateInitiativeDraftInput(choiceInput), ballotMode: legacy as never }),
      InitiativeBallotModeError,
    );
  });

  it("allows the author to set a draft mode but never changes a published mode through ordinary saves", () => {
    const { initiativeId } = createChoice();
    assert.throws(() => saveInitiativeDraft(stranger, initiativeId, { ballotMode: multiple }), /do not have access/);
    assert.throws(() => updateManagedInitiative(owner, initiativeId, { ballotMode: legacy }), invalid);
    const saved = saveInitiativeDraft(owner, initiativeId, validateSaveInitiativeDraftInput({ ballotMode: multiple }));
    assert.equal(saved.metadata.ballotMode, multiple);
    const published = publishInitiative(owner, initiativeId);
    assert.ok(published.firstPublishedAt);
    assert.equal(published.metadata.ballotMode, multiple);

    for (const edit of [saveInitiativeDraft, updatePublishedInitiative, updateManagedInitiative, republishInitiative]) {
      assert.throws(() => edit(owner, initiativeId, { ballotMode: single, title: "Must not apply" }), locked);
    }
    assert.equal(getInitiativeById(initiativeId)?.title, published.title);
    const edited = updatePublishedInitiative(owner, initiativeId, { title: "Edited", ballotMode: multiple });
    assert.equal(edited.title, "Edited");
    const republished = republishInitiative(owner, initiativeId, { title: "Republished" });
    assert.equal(republished.metadata.ballotMode, multiple);
    assert.equal(republished.firstPublishedAt, published.firstPublishedAt);
    assert.throws(() => republishInitiative(owner, initiativeId, { ballotMode: single }), locked);

    assert.equal(archiveInitiative(owner, initiativeId).metadata.ballotMode, multiple);
    assert.throws(() => updateManagedInitiative(owner, initiativeId, { ballotMode: single }), locked);
    assert.throws(() => republishInitiative(owner, initiativeId, { ballotMode: single }), locked);
  });

  it("preserves an existing legacy mode unless explicitly changed on a never-published draft", () => {
    const draft = createChoice();
    const { initiativeId } = draft;
    updateInitiative(initiativeId, { metadata: { ...draft.metadata, ballotMode: legacy } });
    const saved = saveInitiativeDraft(owner, initiativeId, { title: "Legacy draft, renamed" });
    assert.equal(saved.metadata.ballotMode, legacy);
    const echoed = saveInitiativeDraft(owner, initiativeId, validateSaveInitiativeDraftInput({ ballotMode: legacy }));
    assert.equal(echoed.metadata.ballotMode, legacy);
    const migrated = saveInitiativeDraft(owner, initiativeId, { ballotMode: multiple });
    assert.equal(migrated.metadata.ballotMode, multiple);
    assert.throws(() => saveInitiativeDraft(owner, initiativeId, { ballotMode: legacy }), invalid);
    updateInitiative(initiativeId, { metadata: { ...draft.metadata, ballotMode: legacy } });
    assert.equal(publishInitiative(owner, initiativeId).metadata.ballotMode, legacy);
    assert.equal(republishInitiative(owner, initiativeId, { title: "Legacy election" }).metadata.ballotMode, legacy);
    assert.throws(() => updatePublishedInitiative(owner, initiativeId, { ballotMode: single }), locked);
  });

  it("locks historical records with publication evidence, without backfilling an absent mode", () => {
    const draft = createChoice();
    const { initiativeId } = draft;
    updateInitiative(initiativeId, {
      metadata: { ...draft.metadata, ballotMode: undefined },
      timeline: [{ eventId: "historical", eventType: "initiative_projected", timestamp: "2025-01-01T00:00:00.000Z", metadata: {} }],
    });
    assert.throws(() => saveInitiativeDraft(owner, initiativeId, { ballotMode: multiple }), locked);
    assert.equal(saveInitiativeDraft(owner, initiativeId, { ballotMode: single }).metadata.ballotMode, undefined);
    updateInitiative(initiativeId, { lifecyclePhase: "published", timeline: [] });
    assert.throws(() => republishInitiative(owner, initiativeId, { ballotMode: multiple }), locked);
    assert.equal(republishInitiative(owner, initiativeId).metadata.ballotMode, undefined);
  });
});
