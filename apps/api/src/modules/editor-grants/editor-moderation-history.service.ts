/**
 * HU-EDITOR-PANEL-04 — read-only Editor moderation history from administration_audit_log.
 * Shows only the authenticated Editor's own actions in the current authorized country.
 */
import type {
  AdministrationAuditAction,
  EditorModerationHistoryItem,
  EditorModerationHistoryResponse,
} from "@hu/types";
import { EDITOR_ACTIVITY_ACTIONS } from "@hu/types";
import { normalizeCountryInput } from "@hu/geography";

import {
  formatAdminAuditActionLabel,
  projectAdminAuditSafeSummary,
  sanitizeAdminAuditTextForRead,
} from "../administration/admin-audit.projection.js";
import { listAdministrationAuditForEditorHistory } from "../administration/persistence/administration-audit.repository.js";
import { AdministrationForbiddenError } from "../administration/administration.errors.js";
import { parseBoundedLimit, parseBoundedOffset } from "./editor-country-scope.js";
import { assertActiveCountryEditorCapability } from "./editor-grant.authorization.js";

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

function resolveEditorHistoryHref(targetType: string): string | null {
  switch (targetType) {
    case "initiative":
      return "/workspace/editor?section=initiatives";
    case "public_choice_candidate":
      return "/workspace/editor?section=public-choice";
    case "country_affiliation":
      return "/workspace/editor?section=country-people";
    case "media_resource":
      return "/workspace/editor?section=media-resources";
    case "beta_invite":
      return "/workspace/editor?section=beta-access";
    case "blog_post":
    case "blog_comment":
      return "/workspace/publishing";
    default:
      return null;
  }
}

function projectHistoryItem(
  record: Awaited<ReturnType<typeof listAdministrationAuditForEditorHistory>>["records"][number],
): EditorModerationHistoryItem {
  const recordedCountry = record.actionTimeCountryCode
    ? normalizeCountryInput(record.actionTimeCountryCode)
    : null;
  return {
    auditId: record.auditId,
    createdAt: record.createdAt,
    action: record.action,
    actionLabel: formatAdminAuditActionLabel(record.action),
    targetType: record.targetType,
    targetId: record.targetId,
    targetLabel: `${record.targetType}:${record.targetId}`,
    targetHref: resolveEditorHistoryHref(record.targetType),
    reason: record.reason ? sanitizeAdminAuditTextForRead(record.reason) : null,
    outcome: record.afterSummary ? projectAdminAuditSafeSummary(record) : null,
    countryCode: recordedCountry ?? null,
    territoryRecorded: Boolean(recordedCountry || record.actionTimeScopeLevel),
    grantId: record.actorEditorGrantId ?? null,
  };
}

export async function listEditorModerationHistory(input: {
  actorUserId: string;
  action?: string;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
  clientCountryCode?: string | null;
}): Promise<EditorModerationHistoryResponse> {
  const { grant, countryCode } = await assertActiveCountryEditorCapability({
    actorUserId: input.actorUserId,
    capability: "MODERATION_HISTORY_READ",
  });
  if (input.clientCountryCode?.trim()) {
    const requested = normalizeCountryInput(input.clientCountryCode);
    if (!requested || requested !== normalizeCountryInput(countryCode)) {
      throw new AdministrationForbiddenError(
        "Territory is derived from the authenticated Editor grant.",
      );
    }
  }

  const action = parseAction(input.action);
  const limit = parseBoundedLimit(input.limit);
  const offset = parseBoundedOffset(input.offset);
  const listed = await listAdministrationAuditForEditorHistory({
    actorParticipantId: grant.participantId,
    actions: action ? [action] : [...EDITOR_ACTIVITY_ACTIONS],
    countryCode: normalizeCountryInput(countryCode) ?? countryCode,
    from: parseIsoBound(input.from),
    to: parseIsoBound(input.to, true),
    limit,
    offset,
  });

  return {
    items: listed.records.map(projectHistoryItem),
    total: listed.total,
    limit,
    offset,
    hasMore: offset + limit < listed.total,
    countryCode,
    availableActions: EDITOR_ACTIVITY_ACTIONS,
  };
}
