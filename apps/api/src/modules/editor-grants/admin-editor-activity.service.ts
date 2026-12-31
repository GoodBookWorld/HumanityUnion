/**
 * HU-EDITOR-PANEL-04 — Admin platform-wide Editor Activity over administration_audit_log.
 * Historical grant country is not reinterpreted from the current grant.
 */
import type {
  AdministrationAuditAction,
  AdminEditorActivityItem,
  AdminEditorActivityResponse,
} from "@hu/types";
import { EDITOR_ACTIVITY_ACTIONS } from "@hu/types";
import { normalizeCountryInput } from "@hu/geography";

import {
  formatAdminAuditActionLabel,
  projectAdminAuditSafeSummary,
  resolveAdminAuditTargetHref,
  sanitizeAdminAuditTextForRead,
} from "../administration/admin-audit.projection.js";
import {
  AdministrationForbiddenError,
  AdministrationUnauthorizedError,
} from "../administration/administration.errors.js";
import { listAdministrationAuditForAdminEditorActivity } from "../administration/persistence/administration-audit.repository.js";
import { findAuthUserById, findAuthUserByMemberId } from "../auth/auth-user.repository.js";
import { findMemberProfileByUserId } from "../member-profile/member-profile.repository.js";
import { parseBoundedLimit, parseBoundedOffset } from "./editor-country-scope.js";
import { listAllEditorGrants } from "./editor-grant.repository.js";

async function assertAdminActor(userId: string): Promise<void> {
  if (!userId.trim()) {
    throw new AdministrationUnauthorizedError("Authentication is required.");
  }
  const user = await findAuthUserById(userId);
  if (!user || user.role !== "admin") {
    throw new AdministrationForbiddenError("Administrator access is required.");
  }
}

function parseIsoBound(value: string | undefined, endOfDay = false): string | undefined {
  if (!value?.trim()) {
    return undefined;
  }
  const trimmed = value.trim();
  if (endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}T23:59:59.999Z`;
  }
  if (!endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}T00:00:00.000Z`;
  }
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) {
    return undefined;
  }
  return new Date(parsed).toISOString();
}

function parseAction(value: string | undefined): AdministrationAuditAction | undefined {
  if (!value?.trim()) {
    return undefined;
  }
  return (EDITOR_ACTIVITY_ACTIONS as readonly string[]).includes(value)
    ? (value as AdministrationAuditAction)
    : undefined;
}

async function resolveEditorLabel(participantId: string): Promise<string> {
  try {
    const auth = await findAuthUserByMemberId(participantId);
    if (!auth) {
      return participantId;
    }
    const profile = await findMemberProfileByUserId(auth.userId);
    return profile?.displayName?.trim() || auth.displayName?.trim() || participantId;
  } catch {
    return participantId;
  }
}

export async function listAdminEditorActivity(input: {
  actorUserId: string;
  editorParticipantId?: string;
  countryCode?: string;
  action?: string;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
}): Promise<AdminEditorActivityResponse> {
  await assertAdminActor(input.actorUserId);

  const grants = await listAllEditorGrants();
  const editorIds = new Set(grants.map((grant) => grant.participantId));
  const grantByParticipant = new Map(grants.map((grant) => [grant.participantId, grant]));
  const action = parseAction(input.action);
  const countryFilter = input.countryCode
    ? normalizeCountryInput(input.countryCode)
    : null;
  const limit = parseBoundedLimit(input.limit);
  const offset = parseBoundedOffset(input.offset);

  if (input.editorParticipantId && !editorIds.has(input.editorParticipantId)) {
    return {
      items: [],
      total: 0,
      limit,
      offset,
      hasMore: false,
      availableActions: EDITOR_ACTIVITY_ACTIONS,
    };
  }

  const listed = await listAdministrationAuditForAdminEditorActivity({
    actorParticipantIds: [...editorIds],
    actorParticipantId: input.editorParticipantId,
    actions: action ? [action] : [...EDITOR_ACTIVITY_ACTIONS],
    countryCode: countryFilter ?? undefined,
    from: parseIsoBound(input.from),
    to: parseIsoBound(input.to, true),
    limit,
    offset,
  });

  const items: AdminEditorActivityItem[] = [];
  for (const record of listed.records) {
    const grant = grantByParticipant.get(record.actorParticipantId);
    const recordedCountry = record.actionTimeCountryCode
      ? (normalizeCountryInput(record.actionTimeCountryCode) ?? null)
      : null;
    items.push({
      auditId: record.auditId,
      createdAt: record.createdAt,
      editorParticipantId: record.actorParticipantId,
      editorLabel: await resolveEditorLabel(record.actorParticipantId),
      action: record.action,
      actionLabel: formatAdminAuditActionLabel(record.action),
      targetType: record.targetType,
      targetId: record.targetId,
      targetLabel: `${record.targetType}:${record.targetId}`,
      targetHref: resolveAdminAuditTargetHref(record.targetType, record.targetId),
      reason: record.reason ? sanitizeAdminAuditTextForRead(record.reason) : null,
      outcome: record.afterSummary ? projectAdminAuditSafeSummary(record) : null,
      countryCode: recordedCountry ?? null,
      territoryRecorded: Boolean(recordedCountry || record.actionTimeScopeLevel),
      grantId: record.actorEditorGrantId ?? null,
      grantStatusAtRead: grant?.status ?? "missing",
    });
  }

  return {
    items,
    total: listed.total,
    limit,
    offset,
    hasMore: offset + limit < listed.total,
    availableActions: EDITOR_ACTIVITY_ACTIONS,
  };
}
