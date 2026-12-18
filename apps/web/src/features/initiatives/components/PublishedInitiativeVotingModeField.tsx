"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { notifyPublicChoiceElectionRefresh } from "../../public-choice-candidate/public-choice-election-refresh";
import {
  changePublishedInitiativeVotingMode,
  getPublishedInitiativeVotingMode,
  type PublishedInitiativeVotingMode,
} from "../api";
import {
  getInitiativeVotingModeLabelKey,
  getPublishedVotingModeErrorKey,
  type SelectableInitiativeBallotMode,
} from "../initiative-voting-mode";
import { InitiativeVotingModeField } from "./InitiativeVotingModeField";

interface PublishedInitiativeVotingModeFieldProps {
  initiativeId: string;
  refreshKey: string;
  disabled?: boolean;
  onSavingChange: (saving: boolean) => void;
  onUpdated: (updated: PublishedInitiativeVotingMode) => void;
}

export function PublishedInitiativeVotingModeField({
  initiativeId,
  refreshKey,
  disabled,
  onSavingChange,
  onUpdated,
}: PublishedInitiativeVotingModeFieldProps) {
  const t = useTranslations("initiativeExperience.publicChoice.votingMode");
  const common = useTranslations("common");
  const confirmTitleId = useId();
  const confirmBodyId = useId();
  const confirmHeading = useRef<HTMLHeadingElement>(null);
  const selectRef = useRef<HTMLSelectElement>(null);
  const changeButton = useRef<HTMLButtonElement>(null);
  const restoreChangeFocus = useRef(false);
  const loadGeneration = useRef(0);
  const saveInFlight = useRef(false);
  const [current, setCurrent] = useState<PublishedInitiativeVotingMode | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [target, setTarget] = useState<SelectableInitiativeBallotMode | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<ReturnType<typeof getPublishedVotingModeErrorKey> | null>(null);

  const reload = useCallback(async () => {
    const generation = ++loadGeneration.current;
    setCurrent(null);
    setLoadFailed(false);
    setChoosing(false);
    setTarget(null);
    try {
      const state = await getPublishedInitiativeVotingMode(initiativeId);
      if (generation === loadGeneration.current) setCurrent(state);
    } catch {
      if (generation === loadGeneration.current) setLoadFailed(true);
    }
  }, [initiativeId]);

  useEffect(() => {
    void reload();
    return () => { ++loadGeneration.current; };
  }, [reload, refreshKey]);

  function closeChooser() {
    restoreChangeFocus.current = true;
    setTarget(null);
    setChoosing(false);
  }

  async function confirmChange() {
    if (!current?.editable || !target || target === current.ballotMode || disabled || saveInFlight.current) {
      return;
    }

    saveInFlight.current = true;
    setSaving(true);
    onSavingChange(true);
    setSaveError(null);
    let updated: PublishedInitiativeVotingMode;
    try {
      updated = await changePublishedInitiativeVotingMode(
        initiativeId, target, current.ballotModeRevision,
      );
    } catch (error) {
      setSaveError(getPublishedVotingModeErrorKey(error));
      // Discard the old confirmation and read the authoritative state, even
      // after a network error where the write may have reached the server.
      await reload();
      return;
    } finally {
      saveInFlight.current = false;
      setSaving(false);
      onSavingChange(false);
    }

    closeChooser();
    setCurrent(updated);
    onUpdated(updated);
    notifyPublicChoiceElectionRefresh(initiativeId);
  }

  const busy = Boolean(disabled || saving);
  useEffect(() => {
    if (busy) return;
    if (target !== null) {
      confirmHeading.current?.focus();
    } else if (choosing) {
      selectRef.current?.focus();
    } else if (restoreChangeFocus.current && changeButton.current) {
      restoreChangeFocus.current = false;
      changeButton.current.focus();
    }
  }, [busy, choosing, current, target]);

  return (
    <div className="initiative-form-fields__field" aria-busy={saving}>
      {current ? (
        <>
          <InitiativeVotingModeField
            mode={choosing ? target ?? current.ballotMode : current.ballotMode}
            showLocked={!current.editable}
            disabled={busy || target !== null}
            selectRef={selectRef}
            onChange={choosing ? (mode) => setTarget(mode === current.ballotMode ? null : mode) : undefined}
          />
          {current.editable && !choosing ? (
            <div className="initiative-draft-editor__actions">
              <button type="button" ref={changeButton} disabled={busy} onClick={() => setChoosing(true)}>
                {t("change")}
              </button>
            </div>
          ) : null}
          {choosing && !target ? (
            <div className="initiative-draft-editor__actions">
              <button type="button" disabled={busy} onClick={closeChooser}>{common("cancel")}</button>
            </div>
          ) : null}
          {target ? (
            <div
              className="initiative-draft-editor__confirm"
              role="dialog"
              aria-labelledby={confirmTitleId}
              aria-describedby={confirmBodyId}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !busy) {
                  event.stopPropagation();
                  closeChooser();
                }
              }}
            >
              <h3 id={confirmTitleId} tabIndex={-1} ref={confirmHeading}>{t("confirmTitle")}</h3>
              <p id={confirmBodyId}>
                {t("confirmBody", {
                  from: t(getInitiativeVotingModeLabelKey(current.ballotMode)),
                  to: t(getInitiativeVotingModeLabelKey(target)),
                })}
              </p>
              <div className="initiative-draft-editor__actions">
                <button type="button" onClick={closeChooser} disabled={busy}>{common("cancel")}</button>
                <button type="button" onClick={() => void confirmChange()} disabled={busy}>
                  {saving ? common("loading") : t("confirmAction")}
                </button>
              </div>
            </div>
          ) : null}
        </>
      ) : (
        <>
          <span>{t("label")}</span>
          {loadFailed ? (
            <div>
              <p role="alert">{t("loadFailed")}</p>
              <button type="button" disabled={busy} onClick={() => void reload()}>{common("retry")}</button>
            </div>
          ) : <span role="status">{common("loading")}</span>}
        </>
      )}
      {saveError ? <p role="alert" className="initiative-draft-editor__message">{t(saveError)}</p> : null}
    </div>
  );
}
