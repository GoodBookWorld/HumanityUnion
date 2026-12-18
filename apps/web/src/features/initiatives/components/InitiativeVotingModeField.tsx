"use client";

import { DEFAULT_PUBLIC_CHOICE_BALLOT_MODE, type PublicChoiceBallotMode } from "@hu/types";
import { useTranslations } from "next-intl";
import { useId, type Ref } from "react";

import {
  getInitiativeVotingModeLabelKey,
  isSelectableInitiativeBallotMode,
  type SelectableInitiativeBallotMode,
} from "../initiative-voting-mode";

import "./initiative-form-fields.css";

export function InitiativeVotingModeField({
  mode = DEFAULT_PUBLIC_CHOICE_BALLOT_MODE,
  onChange,
  disabled,
  showLocked = true,
  selectRef,
}: {
  mode?: PublicChoiceBallotMode;
  onChange?: (mode: SelectableInitiativeBallotMode) => void;
  disabled?: boolean;
  showLocked?: boolean;
  selectRef?: Ref<HTMLSelectElement>;
}) {
  const t = useTranslations("initiativeExperience.publicChoice.votingMode");
  const id = useId();
  const descriptionId = `${id}-description`;
  const labelKey = getInitiativeVotingModeLabelKey(mode);

  if (!onChange) {
    return (
      <div className="initiative-form-fields__field">
        <span>{t("label")}</span>
        <span>{t(labelKey)}</span>
        {showLocked ? <span className="initiative-form-fields__helper">{t("locked")}</span> : null}
      </div>
    );
  }

  return (
    <div className="initiative-form-fields__field">
      <label htmlFor={id}>{t("label")}</label>
      <select
        className="hu-form-control"
        ref={selectRef}
        id={id}
        name="ballotMode"
        value={mode}
        disabled={disabled}
        aria-describedby={descriptionId}
        onChange={(event) => {
          const value = event.target.value;
          if (isSelectableInitiativeBallotMode(value)) {
            onChange(value);
          }
        }}
      >
        {mode === "SUPPORT_OPPOSE" ? (
          <option value="SUPPORT_OPPOSE" disabled>{t("legacy")}</option>
        ) : null}
        <option value="SELECT_ONE_CANDIDATE">{t("single")}</option>
        <option value="SELECT_MULTIPLE_CANDIDATES">{t("multiple")}</option>
      </select>
      <span className="initiative-form-fields__helper" id={descriptionId}>{t("help")}</span>
    </div>
  );
}
