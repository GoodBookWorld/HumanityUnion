/**
 * HU-EDITOR-PANEL-04 — isolated Country Editor notification inbox.
 * Never reads or writes Admin Notification Center rows.
 */
import { randomUUID } from "node:crypto";

import { normalizeCountryInput } from "@hu/geography";
import type {
  EditorCapabilityId,
  EditorNotification,
  EditorNotificationType,
} from "@hu/types";
import { resolveInitiativeLifecycleProfile } from "@hu/types";

import {
  AdministrationForbiddenError,
  AdministrationValidationError,
} from "../administration/administration.errors.js";
import { assertActiveCountryEditorCapability } from "../editor-grants/editor-grant.authorization.js";
import { listActiveCountryEditorGrants } from "../editor-grants/editor-grant.repository.js";
import { getInitiativeById } from "../initiatives/initiative.store.js";
import { isWorldScopedInitiative } from "../initiatives/initiative-geography.js";
import type { EditorNotificationPersistenceAdapter } from "./editor-notification.types.js";
import {
  EDITOR_NOTIFICATION_DEFAULT_LIST_LIMIT,
  EDITOR_NOTIFICATION_MAX_LIST_LIMIT,
  EDITOR_NOTIFICATION_RETENTION_DAYS,
} from "./editor-notification.types.js";
import { resolveEditorNotificationPersistenceAdapter } from "./persistence/resolve-editor-notification-persistence.js";

export function computeEditorNotificationExpireAt(createdAt: string): string {
  const created = new Date(createdAt).getTime();
  const base = Number.isFinite(created) ? created : Date.now();
  return new Date(base + EDITOR_NOTIFICATION_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
}

function requiredCapabilitiesForNotification(
  type: EditorNotificationType,
): readonly EditorCapabilityId[] {
  switch (type) {
    case "initiative_published":
    case "initiative_republished":
      return ["INITIATIVE_EDIT", "INITIATIVE_MODERATE"];
    case "public_choice_published":
    case "public_choice_republished":
      return ["PUBLIC_CHOICE_EDIT", "PUBLIC_CHOICE_MODERATE"];
    case "country_people_changed":
      return ["COUNTRY_PEOPLE_EDIT"];
    default:
      return [];
  }
}

function grantCanReceive(
  capabilities: readonly EditorCapabilityId[],
  type: EditorNotificationType,
): boolean {
  if (!capabilities.includes("EDITOR_NOTIFICATIONS_READ")) {
    return false;
  }
  return requiredCapabilitiesForNotification(type).some((capability) =>
    capabilities.includes(capability),
  );
}

function safeHrefForType(type: EditorNotificationType): string {
  if (type === "country_people_changed") {
    return "/workspace/editor?section=country-people";
  }
  if (type === "public_choice_published" || type === "public_choice_republished") {
    return "/workspace/editor?section=public-choice";
  }
  return "/workspace/editor?section=initiatives";
}

async function projectToCountryEditors(input: {
  type: EditorNotificationType;
  countryCode: string;
  sourceEventId: string;
  title: string;
  description?: string;
  targetLabel?: string;
  createdAt?: string;
  severity?: EditorNotification["severity"];
  persistence?: EditorNotificationPersistenceAdapter;
}): Promise<{ created: number; skipped: number }> {
  const countryCode = normalizeCountryInput(input.countryCode);
  if (!countryCode) {
    return { created: 0, skipped: 0 };
  }
  const grants = await listActiveCountryEditorGrants(countryCode);
  const persistence = input.persistence ?? resolveEditorNotificationPersistenceAdapter();
  const createdAt = input.createdAt ?? new Date().toISOString();
  let created = 0;
  let skipped = 0;

  for (const grant of grants) {
    if (!grantCanReceive(grant.capabilities, input.type)) {
      skipped += 1;
      continue;
    }
    const notification: EditorNotification = {
      editorNotificationId: randomUUID(),
      recipientParticipantId: grant.participantId,
      recipientGrantId: grant.editorGrantId,
      countryCode,
      type: input.type,
      createdAt,
      title: input.title,
      ...(input.description ? { description: input.description } : {}),
      ...(input.targetLabel ? { targetLabel: input.targetLabel } : {}),
      targetHref: safeHrefForType(input.type),
      requiredCapability: requiredCapabilitiesForNotification(input.type)[0],
      sourceEventId: input.sourceEventId,
      ...(input.severity ? { severity: input.severity } : {}),
      expireAt: computeEditorNotificationExpireAt(createdAt),
    };
    const inserted = await persistence.insertIfAbsent(notification);
    if (inserted) {
      created += 1;
    } else {
      skipped += 1;
    }
  }

  return { created, skipped };
}

export async function projectEditorNotificationForPublishedInitiative(input: {
  initiativeId: string;
  sourceEventId: string;
  createdAt?: string;
  persistence?: EditorNotificationPersistenceAdapter;
}): Promise<{ created: number; skipped: number }> {
  const initiative = getInitiativeById(input.initiativeId);
  if (!initiative) {
    return { created: 0, skipped: 0 };
  }
  if (isWorldScopedInitiative(initiative)) {
    return { created: 0, skipped: 0 };
  }
  const countryCode = initiative.metadata.countrySlug
    ? normalizeCountryInput(initiative.metadata.countrySlug)
    : null;
  if (!countryCode) {
    return { created: 0, skipped: 0 };
  }
  const publicChoice =
    resolveInitiativeLifecycleProfile(initiative.lifecycleProfile) === "PUBLIC_CHOICE";
  return projectToCountryEditors({
    type: publicChoice ? "public_choice_published" : "initiative_published",
    countryCode,
    sourceEventId: input.sourceEventId,
    title: publicChoice ? "New Public Choice election" : "New Standard Initiative",
    description: publicChoice
      ? "A Public Choice election was published in your assigned country."
      : "A Standard Initiative was published in your assigned country.",
    targetLabel: publicChoice
      ? initiative.metadata.communityAssociation?.trim() || initiative.title
      : initiative.title,
    createdAt: input.createdAt,
    persistence: input.persistence,
  });
}

export async function projectEditorNotificationForRepublishedInitiative(input: {
  initiativeId: string;
  updatedAt: string;
  persistence?: EditorNotificationPersistenceAdapter;
}): Promise<{ created: number; skipped: number }> {
  const initiative = getInitiativeById(input.initiativeId);
  if (!initiative || isWorldScopedInitiative(initiative)) {
    return { created: 0, skipped: 0 };
  }
  const countryCode = initiative.metadata.countrySlug
    ? normalizeCountryInput(initiative.metadata.countrySlug)
    : null;
  if (!countryCode) {
    return { created: 0, skipped: 0 };
  }
  const publicChoice =
    resolveInitiativeLifecycleProfile(initiative.lifecycleProfile) === "PUBLIC_CHOICE";
  return projectToCountryEditors({
    type: publicChoice ? "public_choice_republished" : "initiative_republished",
    countryCode,
    sourceEventId: `initiative-republished:${input.initiativeId}:${input.updatedAt}`,
    title: publicChoice ? "Public Choice election updated" : "Initiative updated",
    description: publicChoice
      ? "A Public Choice election in your assigned country was republished."
      : "A Standard Initiative in your assigned country was republished.",
    targetLabel: initiative.title,
    createdAt: input.updatedAt,
    persistence: input.persistence,
  });
}

export async function projectEditorNotificationForCountryPeopleChange(input: {
  countryCode: string;
  entryId: string;
  updatedAt: string;
  action: string;
  targetLabel: string;
  persistence?: EditorNotificationPersistenceAdapter;
}): Promise<{ created: number; skipped: number }> {
  return projectToCountryEditors({
    type: "country_people_changed",
    countryCode: input.countryCode,
    sourceEventId: `country-people:${input.entryId}:${input.action}:${input.updatedAt}`,
    title: "Team & Partners updated",
    description: "A public Team & Partners entry for your assigned country changed.",
    targetLabel: input.targetLabel,
    createdAt: input.updatedAt,
    persistence: input.persistence,
  });
}

function filterAuthorizedNotifications(
  rows: readonly EditorNotification[],
  capabilities: readonly EditorCapabilityId[],
): EditorNotification[] {
  return rows.filter((row) => {
    if (!grantCanReceive(capabilities, row.type)) {
      return false;
    }
    if (!row.targetHref?.startsWith("/workspace/editor")) {
      return false;
    }
    return true;
  });
}

export async function listEditorNotificationsForActor(input: {
  actorUserId: string;
  limit?: number;
  offset?: number;
  clientCountryCode?: string | null;
}): Promise<{ notifications: EditorNotification[]; countryCode: string }> {
  const { grant, countryCode } = await assertActiveCountryEditorCapability({
    actorUserId: input.actorUserId,
    capability: "EDITOR_NOTIFICATIONS_READ",
  });
  if (input.clientCountryCode?.trim()) {
    const requested = normalizeCountryInput(input.clientCountryCode);
    if (!requested || requested !== normalizeCountryInput(countryCode)) {
      throw new AdministrationForbiddenError(
        "Territory is derived from the authenticated Editor grant.",
      );
    }
  }
  const rawLimit = input.limit ?? EDITOR_NOTIFICATION_DEFAULT_LIST_LIMIT;
  const limit = Math.min(
    EDITOR_NOTIFICATION_MAX_LIST_LIMIT,
    Math.max(1, Number.isFinite(rawLimit) ? rawLimit : EDITOR_NOTIFICATION_DEFAULT_LIST_LIMIT),
  );
  const persistence = resolveEditorNotificationPersistenceAdapter();
  const rows = await persistence.list({
    recipientParticipantId: grant.participantId,
    countryCode,
    limit,
    offset: Math.max(0, input.offset ?? 0),
  });
  return {
    notifications: filterAuthorizedNotifications(rows, grant.capabilities),
    countryCode,
  };
}

export async function countEditorNotificationsForActor(input: {
  actorUserId: string;
  clientCountryCode?: string | null;
}): Promise<{ count: number; countryCode: string }> {
  const listed = await listEditorNotificationsForActor({
    actorUserId: input.actorUserId,
    limit: EDITOR_NOTIFICATION_MAX_LIST_LIMIT,
    clientCountryCode: input.clientCountryCode,
  });
  return { count: listed.notifications.length, countryCode: listed.countryCode };
}

export async function dismissEditorNotificationForActor(input: {
  actorUserId: string;
  editorNotificationId: string;
}): Promise<{ dismissed: boolean }> {
  const { grant, countryCode } = await assertActiveCountryEditorCapability({
    actorUserId: input.actorUserId,
    capability: "EDITOR_NOTIFICATIONS_READ",
  });
  if (!input.editorNotificationId.trim()) {
    throw new AdministrationValidationError("Notification id is required.");
  }
  const persistence = resolveEditorNotificationPersistenceAdapter();
  const dismissed = await persistence.dismissOwned({
    editorNotificationId: input.editorNotificationId.trim(),
    recipientParticipantId: grant.participantId,
    countryCode,
  });
  return { dismissed };
}

export async function dismissAllEditorNotificationsForActor(input: {
  actorUserId: string;
}): Promise<{ dismissed: number }> {
  const { grant, countryCode } = await assertActiveCountryEditorCapability({
    actorUserId: input.actorUserId,
    capability: "EDITOR_NOTIFICATIONS_READ",
  });
  const persistence = resolveEditorNotificationPersistenceAdapter();
  const dismissed = await persistence.dismissAllOwned({
    recipientParticipantId: grant.participantId,
    countryCode,
  });
  return { dismissed };
}
