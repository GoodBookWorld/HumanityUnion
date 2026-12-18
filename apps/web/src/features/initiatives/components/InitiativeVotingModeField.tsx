"use client";

import { DEFAULT_PUBLIC_CHOICE_BALLOT_MODE, type PublicChoiceBallotMode } from "@hu/types";
import { useTranslations } from "next-intl";
import { useId } from "react";

import {
  isSelectableInitiativeBallotMode,
  type SelectableInitiativeBallotMode,
} from "../initiative-voting-mode";

import "./initiative-form-fields.css";

export function InitiativeVotingModeField({
  mode = DEFAULT_PUBLIC_CHOICE_BALLOT_MODE,
  onChange,
}: {
  mode?: PublicChoiceBallotMode;
  onChange?: (mode: SelectableInitiativeBallotMode) => void;
}) {
  const t = useTranslations("initiativeExperience.publicChoice.votingMode");
  const id = useId();
  const descriptionId = `${id}-description`;
  const labelKey = mode === "SUPPORT_OPPOSE"
    ? "legacy"
    : mode === "SELECT_MULTIPLE_CANDIDATES" ? "multiple" : "single";

  if (!onChange) {
    return (
      <div className="initiative-form-fields__field">
        <span>{t("label")}</span>
        <span>{t(labelKey)}</span>
        <span className="initiative-form-fields__helper">{t("locked")}</span>
      </div>
    );
  }

  return (
    <div className="initiative-form-fields__field">
      <label htmlFor={id}>{t("label")}</label>
      <select
        className="hu-form-control"
        id={id}
        name="ballotMode"
        value={mode}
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
