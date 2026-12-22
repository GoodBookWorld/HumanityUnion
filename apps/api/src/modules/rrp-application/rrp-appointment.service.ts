/**
 * HU-RRP-03C — administrator confirm-appointment (approve + platform designation).
 * Authz: admin only. Platform "Representative" designation is internal only —
 * not legal authority, employment, funding entitlement, or admin permissions.
 * Application fundingModel semantics are unchanged (not a funding commitment).
 */

import type {
  AdminRrpApplicationDetail,
  RrpAppointmentDetail,
  RrpConfirmAppointmentResult,
  RrpRevokeAppointmentResult,
  RrpApplicationDecisionHistoryEntry,
  RrpApplicationRecord,
} from "@hu/types";

import { recordAdministrationAuditBestEffort } from "../administration/audit.service.js";
import { findAuthUserById } from "../auth/auth-user.repository.js";
import { isMongoConfigured } from "../../infrastructure/mongodb/mongo-config.js";
import { runMongoTransaction } from "../../infrastructure/mongodb/mongo-transaction.js";
import { assertAdminMayTransition } from "./rrp-application.lifecycle.js";
import {
  RrpApplicationAccessDeniedError,
  RrpApplicationConflictError,
  RrpApplicationNotFoundError,
  RrpApplicationValidationError,
} from "./rrp-application.errors.js";
import {
  buildRrpApplicationAuditSummary,
  toAdminRrpApplicationDetail,
} from "./rrp-application.projection.js";
import {
  findActiveRrpAppointmentBySourceApplicationId,
  findActiveRrpAppointmentForParticipantCountry,
  findRrpAppointmentBySourceApplicationId,
  buildRrpAppointmentRecord,
  insertRrpAppointment,
  isRrpAppointmentForceMemoryForTests,
  revokeRrpAppointmentRecord,
} from "./rrp-appointment.repository.js";
import { assertRrpAppointmentActiveUniqueIndexReady } from "./rrp-appointment.index-readiness.js";
import { assertRrpMessageIntentIndexesReady } from "./rrp-message-intent.index-readiness.js";
import {
  buildRrpAppointmentMessageIntent,
  findRrpAppointmentMessageIntentByAppointmentId,
  insertRrpAppointmentMessageIntentIdempotent,
} from "./rrp-appointment-message-intent.repository.js";
import {
  deliverRrpMessageIntentBestEffort,
  retryRrpAppointmentMessageIntentDelivery,
} from "./rrp-message-intent.delivery.js";
import {
  findRrpApplicationById,
  isRrpApplicationHiddenFromParticipants,
  replaceRrpApplicationIfRevision,
} from "./rrp-application.repository.js";
import { parseExpectedRevision } from "./rrp-application.validation.js";
import { RRP_REVIEW_NOTE_MAX_LENGTH } from "./rrp-application.constants.js";
import { assertRrpApplicationWritesEnabled } from "./rrp-application-writes.activation.js";

export { retryRrpAppointmentMessageIntentDelivery };

function toAppointmentDetail(record: {
  appointmentId: string;
  participantId: string;
  representCountryCode: string;
  sourceApplicationId: string;
  status: "active" | "revoked";
  appointedAt: string;
  revision: number;
}): RrpAppointmentDetail {
  return {
    appointmentId: record.appointmentId,
    participantId: record.participantId,
    representCountryCode: record.representCountryCode,
    sourceApplicationId: record.sourceApplicationId,
    status: record.status,
    appointedAt: record.appointedAt,
    revision: record.revision,
  };
}

async function assertAdminActor(userId: string): Promise<{
  userId: string;
  participantId: string;
}> {
  const user = await findAuthUserById(userId);
  if (!user || user.role !== "admin") {
    throw new RrpApplicationAccessDeniedError("Administrator access is required.");
  }
  if (user.status !== "active") {
    throw new RrpApplicationAccessDeniedError("Administrator account is not active.");
  }
  return { userId: user.userId, participantId: user.memberId };
}

function validateConfirmAppointmentBody(body: unknown): { expectedRevision: number } {
  if (!body || typeof body !== "object") {
    throw new RrpApplicationValidationError("Request body must be an object.");
  }
  const expectedRevision = parseExpectedRevision(body as Record<string, unknown>, true);
  if (expectedRevision === undefined) {
    throw new RrpApplicationValidationError("expectedRevision is required.");
  }
  return { expectedRevision };
}

async function applyConfirmAppointmentInMemory(input: {
  admin: { userId: string; participantId: string };
  current: RrpApplicationRecord;
  expectedRevision: number;
}): Promise<{
  application: AdminRrpApplicationDetail;
  appointment: RrpAppointmentDetail;
  messageIntentRecorded: boolean;
  intent: Awaited<ReturnType<typeof buildRrpAppointmentMessageIntent>>;
}> {
  const existingAppointment = await findActiveRrpAppointmentBySourceApplicationId(
    input.current.applicationId,
  );
  if (input.current.status === "approved" && existingAppointment) {
    const intent =
      (await findRrpAppointmentMessageIntentByAppointmentId(existingAppointment.appointmentId)) ??
      buildRrpAppointmentMessageIntent({
        appointmentId: existingAppointment.appointmentId,
        applicationId: input.current.applicationId,
        applicationRevision: input.current.revision,
        recipientParticipantId: input.current.participantId,
        adminParticipantId: input.admin.participantId,
        representCountryCode: input.current.representCountryCode,
      });
    if (!(await findRrpAppointmentMessageIntentByAppointmentId(existingAppointment.appointmentId))) {
      await insertRrpAppointmentMessageIntentIdempotent(intent);
    }
    return {
      application: toAdminRrpApplicationDetail(
        input.current,
        toAppointmentDetail(existingAppointment),
      ),
      appointment: toAppointmentDetail(existingAppointment),
      messageIntentRecorded: true,
      intent,
    };
  }

  if (input.current.revision !== input.expectedRevision) {
    throw new RrpApplicationConflictError(
      "Application was updated by another request. Refresh and try again.",
    );
  }

  assertAdminMayTransition({
    fromStatus: input.current.status,
    decision: "approve",
  });

  const conflicting = await findActiveRrpAppointmentForParticipantCountry({
    participantId: input.current.participantId,
    representCountryCode: input.current.representCountryCode,
  });
  if (conflicting && conflicting.sourceApplicationId !== input.current.applicationId) {
    throw new RrpApplicationConflictError(
      "An active Representative appointment already exists for this participant and country.",
    );
  }

  const now = new Date().toISOString();
  const historyEntry: RrpApplicationDecisionHistoryEntry = {
    fromStatus: input.current.status,
    toStatus: "approved",
    at: now,
    byUserId: input.admin.userId,
    byRole: "admin",
    note: null,
  };

  const nextApplication: RrpApplicationRecord = {
    ...input.current,
    status: "approved",
    updatedAt: now,
    reviewedAt: now,
    reviewerAdminUserId: input.admin.userId,
    revision: input.current.revision + 1,
    decisionHistory: [...input.current.decisionHistory, historyEntry],
  };

  const updated = await replaceRrpApplicationIfRevision({
    expectedRevision: input.expectedRevision,
    next: nextApplication,
  });
  if (!updated) {
    throw new RrpApplicationConflictError(
      "Application was updated by another request. Refresh and try again.",
    );
  }

  const appointment = buildRrpAppointmentRecord({
    participantId: updated.participantId,
    userId: updated.userId,
    representCountryCode: updated.representCountryCode,
    sourceApplicationId: updated.applicationId,
    appointedByAdminUserId: input.admin.userId,
    appointedAt: now,
  });
  await insertRrpAppointment(appointment);

  const intent = buildRrpAppointmentMessageIntent({
    appointmentId: appointment.appointmentId,
    applicationId: updated.applicationId,
    applicationRevision: updated.revision,
    recipientParticipantId: updated.participantId,
    adminParticipantId: input.admin.participantId,
    representCountryCode: updated.representCountryCode,
  });
  await insertRrpAppointmentMessageIntentIdempotent(intent);

  recordAdministrationAuditBestEffort({
    actorParticipantId: input.admin.participantId,
    action: "rrp.application.approve_and_appoint",
    targetType: "rrp_application",
    targetId: updated.applicationId,
    beforeSummary: buildRrpApplicationAuditSummary(input.current),
    afterSummary: `${buildRrpApplicationAuditSummary(updated)};appointmentId=${appointment.appointmentId}`,
  });

  return {
    application: toAdminRrpApplicationDetail(updated, toAppointmentDetail(appointment)),
    appointment: toAppointmentDetail(appointment),
    messageIntentRecorded: true,
    intent,
  };
}

/**
 * Approve application + create active appointment + durable message intent.
 * DM delivery is best-effort after commit.
 */
export async function confirmRrpAppointmentForAdminActor(input: {
  actorUserId: string;
  applicationId: string;
  body: unknown;
}): Promise<RrpConfirmAppointmentResult> {
  assertRrpApplicationWritesEnabled();
  const admin = await assertAdminActor(input.actorUserId);
  const { expectedRevision } = validateConfirmAppointmentBody(input.body);

  if (isRrpApplicationHiddenFromParticipants(input.applicationId)) {
    throw new RrpApplicationConflictError("An excluded application cannot be appointed.");
  }

  const current = await findRrpApplicationById(input.applicationId);
  if (!current) {
    throw new RrpApplicationNotFoundError();
  }

  // In-memory / unconfigured Mongo: sequential path (transaction not required).
  // Isolated MongoMemoryReplSet E2E keeps forceMemory=false and uses real transactions.
  const useMemoryPath =
    isRrpAppointmentForceMemoryForTests() || !isMongoConfigured();

  if (!useMemoryPath) {
    // Ensure indexes before opening a transaction (createIndex is not safe mid-txn).
    await assertRrpAppointmentActiveUniqueIndexReady();
    await assertRrpMessageIntentIndexesReady();
  }

  const committed = useMemoryPath
    ? await applyConfirmAppointmentInMemory({ admin, current, expectedRevision })
    : await runMongoTransaction(async (session) => {
        const existingAppointment = await findActiveRrpAppointmentBySourceApplicationId(
          current.applicationId,
        );
        if (current.status === "approved" && existingAppointment) {
          let intent = await findRrpAppointmentMessageIntentByAppointmentId(
            existingAppointment.appointmentId,
          );
          if (!intent) {
            intent = buildRrpAppointmentMessageIntent({
              appointmentId: existingAppointment.appointmentId,
              applicationId: current.applicationId,
              applicationRevision: current.revision,
              recipientParticipantId: current.participantId,
              adminParticipantId: admin.participantId,
              representCountryCode: current.representCountryCode,
            });
            await insertRrpAppointmentMessageIntentIdempotent(intent, { session });
          }
          return {
            application: toAdminRrpApplicationDetail(
              current,
              toAppointmentDetail(existingAppointment),
            ),
            appointment: toAppointmentDetail(existingAppointment),
            messageIntentRecorded: true,
            intent,
          };
        }

        if (current.revision !== expectedRevision) {
          throw new RrpApplicationConflictError(
            "Application was updated by another request. Refresh and try again.",
          );
        }

        assertAdminMayTransition({
          fromStatus: current.status,
          decision: "approve",
        });

        const conflicting = await findActiveRrpAppointmentForParticipantCountry({
          participantId: current.participantId,
          representCountryCode: current.representCountryCode,
        });
        if (conflicting && conflicting.sourceApplicationId !== current.applicationId) {
          throw new RrpApplicationConflictError(
            "An active Representative appointment already exists for this participant and country.",
          );
        }

        const now = new Date().toISOString();
        const historyEntry: RrpApplicationDecisionHistoryEntry = {
          fromStatus: current.status,
          toStatus: "approved",
          at: now,
          byUserId: admin.userId,
          byRole: "admin",
          note: null,
        };

        const nextApplication: RrpApplicationRecord = {
          ...current,
          status: "approved",
          updatedAt: now,
          reviewedAt: now,
          reviewerAdminUserId: admin.userId,
          revision: current.revision + 1,
          decisionHistory: [...current.decisionHistory, historyEntry],
        };

        const updated = await replaceRrpApplicationIfRevision({
          expectedRevision,
          next: nextApplication,
          session,
        });
        if (!updated) {
          throw new RrpApplicationConflictError(
            "Application was updated by another request. Refresh and try again.",
          );
        }

        const appointment = buildRrpAppointmentRecord({
          participantId: updated.participantId,
          userId: updated.userId,
          representCountryCode: updated.representCountryCode,
          sourceApplicationId: updated.applicationId,
          appointedByAdminUserId: admin.userId,
          appointedAt: now,
        });
        await insertRrpAppointment(appointment, { session });

        const intent = buildRrpAppointmentMessageIntent({
          appointmentId: appointment.appointmentId,
          applicationId: updated.applicationId,
          applicationRevision: updated.revision,
          recipientParticipantId: updated.participantId,
          adminParticipantId: admin.participantId,
          representCountryCode: updated.representCountryCode,
        });
        await insertRrpAppointmentMessageIntentIdempotent(intent, { session });

        recordAdministrationAuditBestEffort({
          actorParticipantId: admin.participantId,
          action: "rrp.application.approve_and_appoint",
          targetType: "rrp_application",
          targetId: updated.applicationId,
          beforeSummary: buildRrpApplicationAuditSummary(current),
          afterSummary: `${buildRrpApplicationAuditSummary(updated)};appointmentId=${appointment.appointmentId}`,
        });

        return {
          application: toAdminRrpApplicationDetail(updated, toAppointmentDetail(appointment)),
          appointment: toAppointmentDetail(appointment),
          messageIntentRecorded: true,
          intent,
        };
      });

  const messageWarning = await deliverRrpMessageIntentBestEffort(committed.intent);

  return {
    application: committed.application,
    appointment: committed.appointment,
    messageIntentRecorded: committed.messageIntentRecorded,
    ...(messageWarning ? { messageWarning } : {}),
  };
}

function validateRevokeAppointmentBody(body: unknown): { note: string | null } {
  if (body === undefined || body === null) {
    return { note: null };
  }
  if (typeof body !== "object" || Array.isArray(body)) {
    throw new RrpApplicationValidationError("Request body must be an object.");
  }
  const record = body as Record<string, unknown>;
  if (!("note" in record) || record.note === undefined || record.note === null) {
    return { note: null };
  }
  if (typeof record.note !== "string") {
    throw new RrpApplicationValidationError("note must be a string.");
  }
  const trimmed = record.note.trim();
  if (trimmed.length > RRP_REVIEW_NOTE_MAX_LENGTH) {
    throw new RrpApplicationValidationError(
      `note must be at most ${RRP_REVIEW_NOTE_MAX_LENGTH} characters.`,
    );
  }
  return { note: trimmed.length > 0 ? trimmed : null };
}

/**
 * HU-RRP-FINAL-03B — revoke Representative platform designation for an application.
 * Admin-only. Does not mutate auth.role, application status/history, or other appointments.
 * Does not send a new Messages notification (deferred).
 */
export async function revokeRrpAppointmentForAdminActor(input: {
  actorUserId: string;
  applicationId: string;
  body: unknown;
}): Promise<RrpRevokeAppointmentResult> {
  assertRrpApplicationWritesEnabled();
  const admin = await assertAdminActor(input.actorUserId);
  const { note } = validateRevokeAppointmentBody(input.body);

  const application = await findRrpApplicationById(input.applicationId);
  if (!application) {
    throw new RrpApplicationNotFoundError();
  }

  let appointment = await findActiveRrpAppointmentBySourceApplicationId(application.applicationId);
  if (!appointment) {
    const anyAppointment = await findRrpAppointmentBySourceApplicationId(application.applicationId);
    if (!anyAppointment) {
      throw new RrpApplicationNotFoundError("Representative appointment not found.");
    }
    if (anyAppointment.status === "revoked") {
      // Idempotent: already revoked — no duplicate administration audit.
      if (
        anyAppointment.sourceApplicationId !== application.applicationId ||
        anyAppointment.participantId !== application.participantId ||
        anyAppointment.representCountryCode !== application.representCountryCode
      ) {
        throw new RrpApplicationConflictError(
          "Appointment does not match the selected application.",
        );
      }
      return {
        application: toAdminRrpApplicationDetail(application, null),
        appointment: toAppointmentDetail(anyAppointment),
        transitioned: false,
      };
    }
    throw new RrpApplicationConflictError(
      "Appointment cannot be revoked from the current status.",
    );
  }

  if (
    appointment.sourceApplicationId !== application.applicationId ||
    appointment.participantId !== application.participantId ||
    appointment.representCountryCode !== application.representCountryCode
  ) {
    throw new RrpApplicationConflictError(
      "Appointment does not match the selected application.",
    );
  }

  const { record, transitioned } = await revokeRrpAppointmentRecord({
    appointmentId: appointment.appointmentId,
    revokedByAdminUserId: admin.userId,
    note,
  });

  if (transitioned) {
    recordAdministrationAuditBestEffort({
      actorParticipantId: admin.participantId,
      action: "rrp.appointment.revoke",
      targetType: "rrp_appointment",
      targetId: record.appointmentId,
      beforeSummary: `status=active;applicationId=${application.applicationId};country=${application.representCountryCode};appointmentId=${record.appointmentId}`,
      afterSummary: `status=revoked;applicationId=${application.applicationId};country=${application.representCountryCode};appointmentId=${record.appointmentId};revision=${record.revision}`,
    });
  }

  return {
    application: toAdminRrpApplicationDetail(application, null),
    appointment: toAppointmentDetail(record),
    transitioned,
  };
}
