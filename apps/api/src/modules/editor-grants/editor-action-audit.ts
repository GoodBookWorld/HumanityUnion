/**
 * HU-EDITOR-PANEL-04 — capture grant identity and action-time territory for Editor audits.
 * Actor identity and territory are resolved from the authenticated grant, never from the client.
 */
import type { AdministrationAuditAction, AdministrationAuditAppendInput } from "@hu/types";
import { EDITOR_ACTIVITY_ACTIONS } from "@hu/types";

import { findAuthUserById, findAuthUserByMemberId } from "../auth/auth-user.repository.js";
import { findEditorGrantByParticipantId } from "./editor-grant.repository.js";

const EDITOR_ACTIVITY_ACTION_SET = new Set<string>(EDITOR_ACTIVITY_ACTIONS);

export function isEditorActivityAction(action: AdministrationAuditAction): boolean {
  return EDITOR_ACTIVITY_ACTION_SET.has(action);
}

export async function resolveEditorActionAuditContext(actorUserId: string): Promise<{
  actorParticipantId: string;
  actorEditorGrantId: string;
  actionTimeScopeLevel: "WORLD" | "COUNTRY" | "REGION" | "CITY";
  actionTimeCountryCode?: string;
  actionTimeRegionCode?: string;
  actionTimeCommunityCode?: string;
} | null> {
  const user = await findAuthUserById(actorUserId);
  if (!user || user.status !== "active" || user.role === "admin") {
    return null;
  }
  const grant = await findEditorGrantByParticipantId(user.memberId);
  if (!grant || grant.status !== "ACTIVE") {
    return null;
  }
  return {
    actorParticipantId: user.memberId,
    actorEditorGrantId: grant.editorGrantId,
    actionTimeScopeLevel: grant.geographicScope.level,
    ...(grant.geographicScope.countryCode
      ? { actionTimeCountryCode: grant.geographicScope.countryCode }
      : {}),
    ...(grant.geographicScope.regionCode
      ? { actionTimeRegionCode: grant.geographicScope.regionCode }
      : {}),
    ...(grant.geographicScope.communityCode
      ? { actionTimeCommunityCode: grant.geographicScope.communityCode }
      : {}),
  };
}

export async function enrichEditorActionAuditInput(
  input: AdministrationAuditAppendInput,
): Promise<AdministrationAuditAppendInput> {
  if (
    input.actorEditorGrantId ||
    input.actionTimeCountryCode ||
    !isEditorActivityAction(input.action)
  ) {
    return input;
  }

  try {
    const user = await findAuthUserByMemberId(input.actorParticipantId);
    if (!user || user.role === "admin") {
      return input;
    }
    const grant = await findEditorGrantByParticipantId(user.memberId);
    if (!grant) {
      return input;
    }
    return {
      ...input,
      actorEditorGrantId: grant.editorGrantId,
      actionTimeScopeLevel: grant.geographicScope.level,
      ...(grant.geographicScope.countryCode
        ? { actionTimeCountryCode: grant.geographicScope.countryCode }
        : {}),
      ...(grant.geographicScope.regionCode
        ? { actionTimeRegionCode: grant.geographicScope.regionCode }
        : {}),
      ...(grant.geographicScope.communityCode
        ? { actionTimeCommunityCode: grant.geographicScope.communityCode }
        : {}),
    };
  } catch {
    return input;
  }
}
