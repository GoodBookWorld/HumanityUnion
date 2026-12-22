"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";

import type { InitiativeImplementationCommitmentProposalStatus } from "@hu/types";

import { ConfirmDialog } from "../../../design-system";
import { resolveParticipantErrorMessage } from "../../../lib/participant-error-message";
import { getPublicInitiativeImplementationCommitment } from "../../initiative-implementation-commitment/api";
import {
  acceptInitiativeImplementationCommitment,
  declineInitiativeImplementationCommitment,
} from "../../initiative-implementation-commitment-lifecycle/api";

export type ProposalActionResolution = "accepted" | "declined" | "pending" | "unavailable";

interface ImplementationCommitmentProposalActionsProps {
  /** Canonical Commitment id — never Action text or Initiative title. */
  readonly commitmentId: string;
  readonly relatedUrl?: string | null;
  readonly viewerParticipantId: string | null;
  readonly onResolved?: (resolution: "accepted" | "declined") => void;
}

/**
 * Pack 19A.4 / 19A.5 — notification/reminder surface only.
 * Invokes canonical Accept/Decline APIs; does not re-implement authorization.
 * Transfer invitees act while proposalStatus remains accepted and
 * pendingProposedParticipantId matches the viewer.
 */
export function ImplementationCommitmentProposalActions({
  commitmentId,
  relatedUrl,
  viewerParticipantId,
  onResolved,
}: ImplementationCommitmentProposalActionsProps) {
  const t = useTranslations("notifications");
  const tLifecycleState = useTranslations("initiativeExperience.states");
  const [resolution, setResolution] = useState<ProposalActionResolution>("pending");
  const [proposalStatus, setProposalStatus] = useState<
    InitiativeImplementationCommitmentProposalStatus | null | undefined
  >(undefined);
  const [isTransferInvite, setIsTransferInvite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmMode, setConfirmMode] = useState<"accept" | "decline" | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const reconcile = useCallback(async () => {
    const projection = await getPublicInitiativeImplementationCommitment(commitmentId);

    if (!projection) {
      setResolution("unavailable");
      setProposalStatus(null);
      setIsTransferInvite(false);
      return;
    }

    setProposalStatus(projection.proposalStatus);

    if (projection.status === "completed" || projection.status === "withdrawn") {
      setResolution(projection.status === "completed" ? "accepted" : "unavailable");
      setIsTransferInvite(false);
      return;
    }

    const transferInvite =
      Boolean(viewerParticipantId) &&
      projection.proposalStatus === "accepted" &&
      projection.pendingProposedParticipantId === viewerParticipantId;

    setIsTransferInvite(transferInvite);

    if (transferInvite) {
      setResolution("pending");
      return;
    }

    if (
      projection.proposalStatus === "proposed" &&
      viewerParticipantId &&
      projection.responsibleParticipantId === viewerParticipantId
    ) {
      setResolution("pending");
      return;
    }

    if (projection.proposalStatus === "accepted") {
      setResolution("accepted");
      return;
    }

    if (projection.proposalStatus === "declined") {
      setResolution("declined");
      return;
    }

    setResolution("unavailable");
  }, [commitmentId, viewerParticipantId]);

  useEffect(() => {
    void reconcile().catch(() => {
      setResolution("unavailable");
    });
  }, [reconcile]);

  async function runTransition(mode: "accept" | "decline") {
    setBusy(true);
    setError(null);
    const transferMode = isTransferInvite;

    try {
      if (mode === "accept") {
        await acceptInitiativeImplementationCommitment(commitmentId);
        setSuccessMessage(
          transferMode
            ? t("proposalActions.acceptedTransferSuccess")
            : t("proposalActions.acceptedSuccess"),
        );
        onResolved?.("accepted");
      } else {
        await declineInitiativeImplementationCommitment(commitmentId);
        setSuccessMessage(
          transferMode
            ? t("proposalActions.declinedTransferSuccess")
            : t("proposalActions.declinedSuccess"),
        );
        onResolved?.("declined");
      }
    } catch (error) {
      const unavailable = tLifecycleState("unavailable");
      setError(resolveParticipantErrorMessage(error, t("proposalActions.requestFailed"), {
        byCode: {
          AUTHENTICATION_REQUIRED: t("signInPrompt"),
          IMPLEMENTATION_COMMITMENT_NOT_FOUND: unavailable,
          IMPLEMENTATION_COMMITMENT_FORBIDDEN: unavailable,
          IMPLEMENTATION_COMMITMENT_PROPOSAL_UNAVAILABLE: unavailable,
          IMPLEMENTATION_COMMITMENT_TRANSFER_UNAVAILABLE: unavailable,
          IMPLEMENTATION_COMMITMENT_ALREADY_ACCEPTED: t("proposalActions.accepted"),
          IMPLEMENTATION_COMMITMENT_ALREADY_DECLINED: t("proposalActions.declined"),
        },
      }));
    } finally {
      setConfirmMode(null);
      await reconcile().catch(() => undefined);
      setBusy(false);
    }
  }

  const relatedLink = relatedUrl ? (
    <Link className="notifications-page__link" href={relatedUrl}>
      {t("actions.viewRelatedCivicRecord")}
    </Link>
  ) : null;

  if (proposalStatus === undefined) {
    return (
      <p className="notifications-page__meta">{t("proposalActions.checkingStatus")}</p>
    );
  }

  const resolvedLabel =
    resolution === "accepted" ? t("proposalActions.accepted") :
    resolution === "declined" ? t("proposalActions.declined") : null;
  const errorMessage = error && error !== resolvedLabel ? (
    <p className="notifications-page__proposal-error" role="alert">{error}</p>
  ) : null;

  if (resolution !== "pending") {
    return (
      <div className="notifications-page__proposal-actions">
        {errorMessage}
        {resolvedLabel ? (
          <span className="notifications-page__proposal-resolved" role="status">{resolvedLabel}</span>
        ) : null}
        {successMessage ? (
          <span className="notifications-page__proposal-success" role={resolvedLabel ? undefined : "status"}>
            {successMessage}
          </span>
        ) : null}
        {relatedLink}
      </div>
    );
  }

  return (
    <div className="notifications-page__proposal-actions">
      {errorMessage}
      {isTransferInvite ? (
        <p className="notifications-page__meta">{t("proposalActions.transferPrompt")}</p>
      ) : null}
      <button
        type="button"
        className="notifications-page__button notifications-page__button--primary"
        disabled={busy}
        onClick={() => setConfirmMode("accept")}
      >
        {t("proposalActions.accept")}
      </button>
      <button
        type="button"
        className="notifications-page__button"
        disabled={busy}
        onClick={() => setConfirmMode("decline")}
      >
        {t("proposalActions.decline")}
      </button>
      {relatedLink}

      <ConfirmDialog
        isOpen={confirmMode === "accept"}
        title={
          isTransferInvite
            ? t("proposalActions.acceptTransferTitle")
            : t("proposalActions.acceptTitle")
        }
        description={
          isTransferInvite
            ? t("proposalActions.acceptTransferDescription")
            : t("proposalActions.acceptDescription")
        }
        confirmLabel={t("proposalActions.accept")}
        cancelLabel={t("actions.cancel")}
        destructive={false}
        isConfirming={busy}
        onCancel={() => {
          if (!busy) setConfirmMode(null);
        }}
        onConfirm={() => void runTransition("accept")}
      />
      <ConfirmDialog
        isOpen={confirmMode === "decline"}
        title={
          isTransferInvite
            ? t("proposalActions.declineTransferTitle")
            : t("proposalActions.declineTitle")
        }
        description={
          isTransferInvite
            ? t("proposalActions.declineTransferDescription")
            : t("proposalActions.declineDescription")
        }
        confirmLabel={t("proposalActions.decline")}
        cancelLabel={t("actions.cancel")}
        destructive
        isConfirming={busy}
        onCancel={() => {
          if (!busy) setConfirmMode(null);
        }}
        onConfirm={() => void runTransition("decline")}
      />
    </div>
  );
}
