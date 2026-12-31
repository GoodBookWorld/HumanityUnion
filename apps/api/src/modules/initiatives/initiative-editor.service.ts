/**
 * Pack 12B2 — Delegated Initiative content editing for ACTIVE Editors.
 * Does not transfer stewardship. Reuses steward content mutation cores.
 */
import {
  INITIATIVE_ADMIN_BLOCKED_MUTATION_MESSAGE,
  INITIATIVE_EDITOR_BLOCKED_MUTATION_MESSAGE,
  PUBLIC_CHOICE_ELECTION_ADMIN_BLOCKED_MUTATION_MESSAGE,
  PUBLIC_CHOICE_ELECTION_EDITOR_BLOCKED_MUTATION_MESSAGE,
  resolveEffectiveModerationBlock,
  resolveInitiativeLifecycleProfile,
  type Initiative,
} from "@hu/types";

import { AdministrationValidationError } from "../administration/administration.errors.js";
import { record } from "../administration/audit.service.js";
import { findAuthUserById } from "../auth/auth-user.repository.js";
import { resolveEditorActionAuditContext } from "../editor-grants/editor-action-audit.js";
import { assertEditorCanMutate } from "../editor-grants/editor-grant.authorization.js";
import { projectEditorNotificationForRepublishedInitiative } from "../editor-notifications/editor-notification.service.js";
import { initiativeContentGeography } from "../editor-grants/editor-content-geography.js";
import { resolveInitiativeBallotModeUpdate } from "./initiative-ballot-mode.js";
import { getInitiativeById } from "./initiative.store.js";
import type { SaveInitiativeDraftInput } from "./initiative.validators.js";
import {
  republishInitiativeContent,
  saveInitiativeDraftContent,
  updatePublishedInitiativeContent,
} from "./initiative.service.js";

function assertAdminBlock(initiative: Initiative): void {
  const resolved = resolveEffectiveModerationBlock(initiative);
  if (!resolved.isBlocked) {
    return;
  }
  const isPublicChoice =
    resolveInitiativeLifecycleProfile(initiative.lifecycleProfile) === "PUBLIC_CHOICE";
  if (resolved.authority === "ADMIN") {
    throw new Error(
      isPublicChoice
        ? PUBLIC_CHOICE_ELECTION_ADMIN_BLOCKED_MUTATION_MESSAGE
        : INITIATIVE_ADMIN_BLOCKED_MUTATION_MESSAGE,
    );
  }
  throw new Error(
    isPublicChoice
      ? PUBLIC_CHOICE_ELECTION_EDITOR_BLOCKED_MUTATION_MESSAGE
      : INITIATIVE_EDITOR_BLOCKED_MUTATION_MESSAGE,
  );
}

async function assertEditorMayEditInitiative(input: {
  actorUserId: string;
  initiative: Initiative;
  nextCountrySlug?: string;
  nextRegionSlug?: string;
  nextCommunitySlug?: string;
}): Promise<void> {
  const isPublicChoice =
    resolveInitiativeLifecycleProfile(input.initiative.lifecycleProfile) === "PUBLIC_CHOICE";
  const capability = isPublicChoice ? "PUBLIC_CHOICE_EDIT" : "INITIATIVE_EDIT";

  // PUBLIC_CHOICE elections: either INITIATIVE_EDIT or PUBLIC_CHOICE_EDIT may edit content.
  // STANDARD: INITIATIVE_EDIT only.
  const tryCapabilities = isPublicChoice
    ? (["PUBLIC_CHOICE_EDIT", "INITIATIVE_EDIT"] as const)
    : (["INITIATIVE_EDIT"] as const);

  async function assertOne(content: {
    countrySlug?: string;
    regionSlug?: string;
    communitySlug?: string;
  }): Promise<void> {
    let lastError: unknown;
    for (const cap of tryCapabilities) {
      try {
        await assertEditorCanMutate({
          actorUserId: input.actorUserId,
          capability: cap,
          content: initiativeContentGeography(content),
        });
        return;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error(`Editor ${capability} permission is required.`);
  }

  await assertOne({
    countrySlug: input.initiative.metadata.countrySlug,
    regionSlug: input.initiative.metadata.regionSlug,
    communitySlug: input.initiative.metadata.communitySlug,
  });

  await assertOne({
    countrySlug: input.nextCountrySlug ?? input.initiative.metadata.countrySlug,
    regionSlug: input.nextRegionSlug ?? input.initiative.metadata.regionSlug,
    communitySlug: input.nextCommunitySlug ?? input.initiative.metadata.communitySlug,
  });
}

/**
 * Load Initiative for Editor edit form — scoped + capability checked.
 * STANDARD requires INITIATIVE_EDIT; PUBLIC_CHOICE accepts INITIATIVE_EDIT or PUBLIC_CHOICE_EDIT.
 */
export async function getInitiativeForEditor(input: {
  actorUserId: string;
  initiativeId: string;
}): Promise<Initiative> {
  const initiative = getInitiativeById(input.initiativeId);
  if (!initiative) {
    throw new Error("Initiative not found.");
  }

  await assertEditorMayEditInitiative({
    actorUserId: input.actorUserId,
    initiative,
  });

  return initiative;
}

function getCurrentInitiativeForEditorMutation(authorized: Initiative): Initiative {
  // Grant checks are asynchronous; the owner may have published while the
  // Editor was waiting. Never apply a draft patch using that stale snapshot.
  const current = getInitiativeById(authorized.initiativeId);
  if (!current) {
    throw new Error("Initiative not found.");
  }
  assertAdminBlock(current);
  if (
    current.lifecycleProfile !== authorized.lifecycleProfile ||
    current.metadata.countrySlug !== authorized.metadata.countrySlug ||
    current.metadata.regionSlug !== authorized.metadata.regionSlug ||
    current.metadata.communitySlug !== authorized.metadata.communitySlug
  ) {
    throw new AdministrationValidationError("Initiative scope changed. Reload and try again.");
  }
  return current;
}

/**
 * Allowed editorial fields (same SaveInitiativeDraftInput as steward):
 * title, description, geography metadata, media/cover, activity/participation,
 * ballotMode for never-published PUBLIC_CHOICE drafts. Not: stewardship
 * transfer, delete, archive, identity.
 */
export async function updateInitiativeAsEditor(input: {
  actorUserId: string;
  initiativeId: string;
  body: SaveInitiativeDraftInput;
}): Promise<Initiative> {
  const initiative = getInitiativeById(input.initiativeId);
  if (!initiative) {
    throw new Error("Initiative not found.");
  }

  assertAdminBlock(initiative);

  await assertEditorMayEditInitiative({
    actorUserId: input.actorUserId,
    initiative,
    nextCountrySlug: input.body.countrySlug,
    nextRegionSlug: input.body.regionSlug,
    nextCommunitySlug: input.body.communitySlug,
  });

  const current = getCurrentInitiativeForEditorMutation(initiative);
  let updated: Initiative;
  switch (current.lifecyclePhase) {
    case "draft":
      updated = saveInitiativeDraftContent(current, input.body);
      break;
    case "published":
    case "projected":
      updated = updatePublishedInitiativeContent(current, input.body);
      break;
    case "archived":
      resolveInitiativeBallotModeUpdate(current, input.body.ballotMode);
      throw new Error("Archived initiatives cannot be updated.");
    default:
      throw new Error("Initiative update is not allowed from the current lifecycle phase.");
  }

  const actor = await findAuthUserById(input.actorUserId);
  if (!actor) {
    throw new Error("Editor actor is required to record the completed action.");
  }
  const auditContext = await resolveEditorActionAuditContext(input.actorUserId);
  const publicChoice =
    resolveInitiativeLifecycleProfile(updated.lifecycleProfile) === "PUBLIC_CHOICE";
  await record({
    actorParticipantId: actor.memberId,
    action: publicChoice ? "editor.public_choice.update" : "editor.initiative.update",
    targetType: "initiative",
    targetId: updated.initiativeId,
    afterSummary: `lifecyclePhase=${updated.lifecyclePhase}`,
    ...(auditContext
      ? {
          actorEditorGrantId: auditContext.actorEditorGrantId,
          actionTimeScopeLevel: auditContext.actionTimeScopeLevel,
          ...(auditContext.actionTimeCountryCode
            ? { actionTimeCountryCode: auditContext.actionTimeCountryCode }
            : {}),
        }
      : {}),
  });

  return updated;
}

export async function republishInitiativeAsEditor(input: {
  actorUserId: string;
  initiativeId: string;
  body?: SaveInitiativeDraftInput;
}): Promise<Initiative> {
  const initiative = getInitiativeById(input.initiativeId);
  if (!initiative) {
    throw new Error("Initiative not found.");
  }

  assertAdminBlock(initiative);

  const body = input.body ?? {};
  await assertEditorMayEditInitiative({
    actorUserId: input.actorUserId,
    initiative,
    nextCountrySlug: body.countrySlug,
    nextRegionSlug: body.regionSlug,
    nextCommunitySlug: body.communitySlug,
  });

  const republished = republishInitiativeContent(
    getCurrentInitiativeForEditorMutation(initiative),
    body,
  );
  const actor = await findAuthUserById(input.actorUserId);
  if (!actor) {
    throw new Error("Editor actor is required to record the completed action.");
  }
  const auditContext = await resolveEditorActionAuditContext(input.actorUserId);
  const publicChoice =
    resolveInitiativeLifecycleProfile(republished.lifecycleProfile) === "PUBLIC_CHOICE";
  await record({
    actorParticipantId: actor.memberId,
    action: publicChoice ? "editor.public_choice.republish" : "editor.initiative.republish",
    targetType: "initiative",
    targetId: republished.initiativeId,
    afterSummary: `lifecyclePhase=${republished.lifecyclePhase}`,
    ...(auditContext
      ? {
          actorEditorGrantId: auditContext.actorEditorGrantId,
          actionTimeScopeLevel: auditContext.actionTimeScopeLevel,
          ...(auditContext.actionTimeCountryCode
            ? { actionTimeCountryCode: auditContext.actionTimeCountryCode }
            : {}),
        }
      : {}),
  });
  void projectEditorNotificationForRepublishedInitiative({
    initiativeId: republished.initiativeId,
    updatedAt: republished.updatedAt,
  }).catch(() => undefined);
  return republished;
}
