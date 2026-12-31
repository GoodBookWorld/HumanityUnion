"use client";

import type { PublicInitiativeWithVersionHistory } from "@hu/types";
import { useLocale, useTranslations } from "next-intl";

import { formatInitiativeExperienceDate } from "../initiative-experience-i18n";
import { InitiativeRevisionSummaryText } from "./InitiativeRevisionSummaryText";

interface PublicInitiativeRevisionHistoryProps {
  initiativeId: string;
  history: PublicInitiativeWithVersionHistory;
  onRevisionSelect: (version: number) => void;
  /** Keep summaries visible without opening public revision documents. */
  readOnly?: boolean;
}

interface RevisionHistoryEntryBodyProps {
  revision: PublicInitiativeWithVersionHistory["revisions"][number];
  isOriginal: boolean;
}

function RevisionHistoryEntryBody({ revision, isOriginal }: RevisionHistoryEntryBodyProps) {
  const t = useTranslations("initiativeExperience");
  const locale = useLocale();

  return (
    <>
      <span className="pie-revisions__version">{t("common.versionN", { version: revision.version })}</span>
      {revision.isCurrent || isOriginal ? (
        <span className="pie-revisions__status">
          {revision.isCurrent ? (
            <span className="pie-revisions__badge pie-revisions__badge--current">
              {t("sidebar.revisions.currentLabel")}
            </span>
          ) : null}
          {isOriginal ? (
            <span className="pie-revisions__badge pie-revisions__badge--original">
              {t("sidebar.revisions.originalLabel")}
            </span>
          ) : null}
        </span>
      ) : null}
      <span className="pie-revisions__date">
        {formatInitiativeExperienceDate(locale, revision.publishedAt, {
          month: "short",
        })}
      </span>
      <span className="pie-revisions__summary">
        <InitiativeRevisionSummaryText
          revisionId={revision.revisionId}
          canonicalSummary={revision.revisionSummary}
        />
      </span>
    </>
  );
}

export function PublicInitiativeRevisionHistory({
  initiativeId: _initiativeId,
  history,
  onRevisionSelect,
  readOnly = false,
}: PublicInitiativeRevisionHistoryProps) {
  const t = useTranslations("initiativeExperience");
  const originalVersion = history.revisions.at(-1)?.version;

  return (
    <section className="pie-revisions" aria-labelledby="pie-revisions-title">
      <div className="pie-revisions__header">
        <h2 id="pie-revisions-title">{t("sidebar.revisions.title")}</h2>
        {history.revisions.length > 0 && !readOnly ? (
          <button
            type="button"
            className="pie-revisions__view-all"
            onClick={() => onRevisionSelect(history.revisions[0]!.version)}
          >
            {t("sidebar.revisions.viewAll")}
          </button>
        ) : null}
      </div>

      {history.revisions.length === 0 ? (
        <p className="pie-empty">{t("sidebar.revisions.empty")}</p>
      ) : (
        <ol className="pie-revisions__list">
          {history.revisions.map((revision) => (
            <li key={revision.revisionId}>
              {readOnly ? (
                <div className="pie-revisions__item">
                  <RevisionHistoryEntryBody
                    revision={revision}
                    isOriginal={revision.version === originalVersion}
                  />
                </div>
              ) : (
                <button
                  type="button"
                  className="pie-revisions__item"
                  onClick={() => onRevisionSelect(revision.version)}
                >
                  <RevisionHistoryEntryBody
                    revision={revision}
                    isOriginal={revision.version === originalVersion}
                  />
                </button>
              )}
            </li>
          ))}
        </ol>
      )}

      {readOnly ? null : (
        <p className="pie-revisions__route-note">{t("sidebar.revisions.routeNote")}</p>
      )}
    </section>
  );
}
