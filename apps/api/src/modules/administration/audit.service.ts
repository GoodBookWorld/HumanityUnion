import { randomUUID } from "node:crypto";
import type { ClientSession } from "mongodb";

import type {
  AdministrationAuditAppendInput,
  AdministrationAuditRecord,
} from "@hu/types";

import { AdministrationValidationError } from "./administration.errors.js";
import { emitAdministrationAuditRecorded } from "./administration.events.js";
import {
  appendAdministrationAuditRecord,
  findAdministrationAuditById,
  listAdministrationAuditByTarget,
  rejectAuditMutation,
} from "./persistence/administration-audit.repository.js";

const SENSITIVE_PATTERNS = [
  /password/i,
  /smtp/i,
  /api[_-]?key/i,
  /bearer\s+/i,
  /mongodb(\+srv)?:\/\//i,
  /authorization:\s*/i,
];

function sanitizeSummary(value: string | undefined, field: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.length > 2000) {
    throw new AdministrationValidationError(`${field} must be at most 2000 characters.`);
  }
  for (const pattern of SENSITIVE_PATTERNS) {
    if (pattern.test(trimmed)) {
      throw new AdministrationValidationError(
        `${field} must not contain secrets or credential material.`,
      );
    }
  }
  return trimmed;
}

/**
 * Canonical AuditService — append-only.
 * Domains must call record(); they must never mutate audit storage directly.
 */
export async function record(
  input: AdministrationAuditAppendInput,
  session?: ClientSession,
): Promise<AdministrationAuditRecord> {
  if (!input.actorParticipantId?.trim()) {
    throw new AdministrationValidationError("actorParticipantId is required.");
  }
  if (!input.targetType?.trim() || !input.targetId?.trim()) {
    throw new AdministrationValidationError("targetType and targetId are required.");
  }

  const { enrichEditorActionAuditInput } = await import(
    "../editor-grants/editor-action-audit.js"
  );
  const enriched = await enrichEditorActionAuditInput(input);

  const recordDoc: AdministrationAuditRecord = {
    auditId: `admin-audit-${randomUUID()}`,
    actorParticipantId: enriched.actorParticipantId.trim(),
    action: enriched.action,
    targetType: enriched.targetType.trim(),
    targetId: enriched.targetId.trim(),
    scope: enriched.scope ?? { scopeType: "global" },
    reason: sanitizeSummary(enriched.reason, "reason"),
    beforeSummary: sanitizeSummary(enriched.beforeSummary, "beforeSummary"),
    afterSummary: sanitizeSummary(enriched.afterSummary, "afterSummary"),
    createdAt: new Date().toISOString(),
    correlationId: enriched.correlationId?.trim() || undefined,
    ...(enriched.actorEditorGrantId
      ? { actorEditorGrantId: enriched.actorEditorGrantId.trim() }
      : {}),
    ...(enriched.actionTimeScopeLevel
      ? { actionTimeScopeLevel: enriched.actionTimeScopeLevel }
      : {}),
    ...(enriched.actionTimeCountryCode
      ? { actionTimeCountryCode: enriched.actionTimeCountryCode.trim().toUpperCase() }
      : {}),
    ...(enriched.actionTimeRegionCode
      ? { actionTimeRegionCode: enriched.actionTimeRegionCode.trim() }
      : {}),
    ...(enriched.actionTimeCommunityCode
      ? { actionTimeCommunityCode: enriched.actionTimeCommunityCode.trim() }
      : {}),
  };

  const saved = await appendAdministrationAuditRecord(recordDoc, session);
  if (session) {
    await emitAdministrationAuditRecorded(saved, session);
  } else {
    await emitAdministrationAuditRecorded(saved).catch(() => {
      /* never block non-transactional domain workflows on outbox */
    });
  }
  return saved;
}

/** Safe fire-and-forget wrapper for domain integration without behavior change. */
export function recordAdministrationAuditBestEffort(
  input: AdministrationAuditAppendInput,
): void {
  void record(input).catch(() => {
    /* never block privileged domain workflows */
  });
}

export async function getAdministrationAuditById(
  auditId: string,
): Promise<AdministrationAuditRecord | null> {
  return findAdministrationAuditById(auditId);
}

export async function listAdministrationAuditsForTarget(input: {
  targetType: string;
  targetId: string;
  limit?: number;
}): Promise<AdministrationAuditRecord[]> {
  return listAdministrationAuditByTarget(input);
}

/** Public no-ops that document immutability for callers/tests. */
export function updateAdministrationAudit(): never {
  return rejectAuditMutation();
}

export function deleteAdministrationAudit(): never {
  return rejectAuditMutation();
}

export const AuditService = {
  record,
  recordBestEffort: recordAdministrationAuditBestEffort,
  getById: getAdministrationAuditById,
  listForTarget: listAdministrationAuditsForTarget,
  update: updateAdministrationAudit,
  delete: deleteAdministrationAudit,
} as const;
