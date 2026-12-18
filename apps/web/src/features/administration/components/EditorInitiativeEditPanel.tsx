"use client";

import { resolvePublicChoiceBallotMode, type Initiative } from "@hu/types";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { Button } from "../../../design-system/components/Button";
import { formatAuthFormError } from "../../../lib/api-client";
import { submitInitiativeVideoLink, uploadInitiativeImage } from "../../media-upload/media-upload-api";
import {
  buildInitiativeFormValuesFromMetadata,
  InitiativeFormFields,
  initiativeFormValuesToSaveInput,
  type InitiativeFormValues,
} from "../../initiatives/components/InitiativeFormFields";
import { InitiativeVotingModeField } from "../../initiatives/components/InitiativeVotingModeField";
import { PublishedInitiativeVotingModeField } from "../../initiatives/components/PublishedInitiativeVotingModeField";
import {
  isInitiativeVotingModeEditable,
  isInitiativeVotingModeLockedError,
} from "../../initiatives/initiative-voting-mode";
import {
  republishEditorInitiative,
  updateEditorInitiative,
} from "../editor-panel-api";

import "../../initiatives/components/initiative-draft-editor.css";

interface EditorInitiativeEditPanelProps {
  initiativeId: string;
  initial: Initiative;
  onClose: () => void;
  onSaved: (initiative: Initiative) => void;
}

interface FormState {
  title: string;
  description: string;
  fields: InitiativeFormValues;
}

function buildFormState(initiative: Initiative): FormState {
  return {
    title: initiative.title,
    description: initiative.description,
    fields: buildInitiativeFormValuesFromMetadata(initiative.metadata),
  };
}

/**
 * Pack 12B2 — Delegated editorial Initiative edit using canonical InitiativeFormFields.
 * No stewardship transfer, archive, or election close.
 */
export function EditorInitiativeEditPanel({
  initiativeId,
  initial,
  onClose,
  onSaved,
}: EditorInitiativeEditPanelProps) {
  const t = useTranslations("initiativeExperience.manage");
  const tVotingMode = useTranslations("initiativeExperience.publicChoice.votingMode");
  const [initiative, setInitiative] = useState(initial);
  const [form, setForm] = useState<FormState>(() => buildFormState(initial));
  const [saving, setSaving] = useState(false);
  const [republishing, setRepublishing] = useState(false);
  const [savingVotingMode, setSavingVotingMode] = useState(false);
  const [coverUploadPending, setCoverUploadPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setInitiative(initial);
    setForm(buildFormState(initial));
  }, [initial]);

  const isArchived = initiative.lifecyclePhase === "archived";
  const isPublicChoice = initiative.lifecycleProfile === "PUBLIC_CHOICE";
  const canEditVotingMode = isInitiativeVotingModeEditable(initiative);
  const canRepublish =
    initiative.lifecyclePhase === "published" || initiative.lifecyclePhase === "projected";

  function buildInput(): Record<string, unknown> {
    return {
      title: form.title,
      description: form.description,
      ...initiativeFormValuesToSaveInput(form.fields, {
        isPublicChoice,
        canEditVotingMode: canEditVotingMode &&
          form.fields.ballotMode !== resolvePublicChoiceBallotMode(initiative.metadata.ballotMode),
        countryRequiredMessage: t("messages.publicChoiceCountryRequired"),
      }),
    };
  }

  function formatEditError(error: unknown): string {
    return isInitiativeVotingModeLockedError(error)
      ? tVotingMode("locked")
      : formatAuthFormError(error);
  }

  if (isArchived) {
    return (
      <div className="initiative-draft-editor">
        <p className="hu-caption">Archived initiatives cannot be edited.</p>
        {isPublicChoice ? <InitiativeVotingModeField mode={initiative.metadata.ballotMode} /> : null}
        <Button type="button" variant="tertiary" onClick={onClose}>
          Close
        </Button>
      </div>
    );
  }

  const editorialBusy = saving || republishing || coverUploadPending;
  const busy = editorialBusy || savingVotingMode;

  return (
    <div className="initiative-draft-editor editor-panel__edit">
      <p className="hu-caption">
        Delegated editorial edit — stewardship is unchanged. Allowed fields: title, description,
        geography, cover/media, activity/participation metadata.
      </p>

      <label className="initiative-draft-editor__field">
        <span>Title</span>
        <input
          type="text"
          value={form.title}
          onChange={(event) => setForm((current) => ({ ...current, title: event.target.value }))}
        />
      </label>

      <label className="initiative-draft-editor__field">
        <span>Short description</span>
        <textarea
          value={form.description}
          rows={4}
          onChange={(event) =>
            setForm((current) => ({ ...current, description: event.target.value }))
          }
        />
      </label>

      <InitiativeFormFields
        values={form.fields}
        lifecycleProfile={initiative.lifecycleProfile}
        canEditVotingMode={canEditVotingMode}
        publishedVotingModeField={isPublicChoice && canRepublish ? (
          <PublishedInitiativeVotingModeField
            key={initiativeId}
            initiativeId={initiativeId}
            refreshKey={initiative.updatedAt}
            disabled={editorialBusy}
            onSavingChange={setSavingVotingMode}
            onUpdated={({ ballotMode, ballotModeRevision }) => {
              const updated = {
                ...initiative,
                metadata: { ...initiative.metadata, ballotMode, ballotModeRevision },
              };
              setInitiative(updated);
              onSaved(updated);
            }}
          />
        ) : undefined}
        initiativeId={initiativeId}
        onChange={(patch) =>
          setForm((current) => ({
            ...current,
            fields: { ...current.fields, ...patch },
          }))
        }
        onImageUpload={async (file) => {
          const uploaded = await uploadInitiativeImage(initiativeId, file);
          return uploaded.mediaUrl;
        }}
        onUncroppedImageUploadPendingChange={setCoverUploadPending}
        onVideoLinkSubmit={(url) => submitInitiativeVideoLink(initiativeId, url)}
      />

      {error ? <p className="hu-caption" role="alert">{error}</p> : null}
      {message ? <p className="hu-caption">{message}</p> : null}

      <div className="initiative-draft-editor__actions">
        <Button
          type="button"
          variant="primary"
          disabled={busy}
          onClick={() => {
            setSaving(true);
            setError(null);
            setMessage(null);
            void Promise.resolve()
              .then(() => updateEditorInitiative(initiativeId, buildInput()))
              .then((updated) => {
                setInitiative(updated);
                setForm(buildFormState(updated));
                setMessage("Initiative updated.");
                onSaved(updated);
              })
              .catch((err: unknown) => setError(formatEditError(err)))
              .finally(() => setSaving(false));
          }}
        >
          {saving ? "Updating…" : "Update"}
        </Button>
        {canRepublish ? (
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setRepublishing(true);
              setError(null);
              setMessage(null);
              void Promise.resolve()
                .then(() => republishEditorInitiative(initiativeId, buildInput()))
                .then((updated) => {
                  setInitiative(updated);
                  setForm(buildFormState(updated));
                  setMessage("Initiative republished.");
                  onSaved(updated);
                })
                .catch((err: unknown) => setError(formatEditError(err)))
                .finally(() => setRepublishing(false));
            }}
          >
            {republishing ? "Republishing…" : "Republish"}
          </Button>
        ) : null}
        <Button type="button" variant="tertiary" onClick={onClose} disabled={busy}>
          Close
        </Button>
      </div>
    </div>
  );
}
