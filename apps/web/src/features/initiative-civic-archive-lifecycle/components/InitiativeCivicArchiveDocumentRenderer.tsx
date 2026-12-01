"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";

import { useBrandSiteName } from "../../brand-localization/useLocalizedBrand";

import type { InitiativeLifecycleArchiveDocument } from "@hu/types";

import { useHuPersistedOrdinaryFields } from "../../language/use-hu-persisted-ordinary-fields";

import {
  resolveCivicArchiveCompletenessSummaryDisplay,
  resolveCivicArchiveSectionDisplayLabel,
  resolveCivicArchiveTimelineStatusDisplayLabel,
  resolveLifecycleStageDisplayLabel,
} from "../../public-initiative-experience/initiative-experience-i18n";
import { useControlledLifecyclePreferredTermsLocale } from "../../language/components/useControlledLifecyclePreferredTermsLocale";

/**
 * Initiative Lifecycle — Part M, Section 22. Shared Archive Document
 * renderer for Author preview, Draft Preview, and Public Result.
 */
export function InitiativeCivicArchiveDocumentRenderer({
  document,
  metaLabel,
  sourceRecordId,
}: {
  readonly document: InitiativeLifecycleArchiveDocument;
  readonly metaLabel?: string;
  /** Published archive version id. Draft preview omits this and stays canonical. */
  readonly sourceRecordId?: string;
}) {
  const t = useTranslations("initiativeExperience");
  const siteName = useBrandSiteName();
  const locale = useControlledLifecyclePreferredTermsLocale();
  const fallbackFields = useMemo(() => {
    const fields: Record<string, string> = {
      title: document.finalArchiveTitle,
      summary: document.finalSummary,
      finalArchiveTitle: document.finalArchiveTitle,
      finalSummary: document.finalSummary,
      lessonsLearned: document.lessonsLearned,
      knowledgeContribution: document.knowledgeContribution,
    };
    for (const section of document.sections) {
      if (section.body.trim()) {
        fields[`section_${section.sectionId}_body`] = section.body;
      }
    }
    return fields;
  }, [document]);
  const persisted = useHuPersistedOrdinaryFields({
    sourceKind: "civic_archive",
    sourceRecordId: sourceRecordId ?? "",
    fallbackFields,
    fieldOrder: Object.keys(fallbackFields),
  });
  const localized = Boolean(
    sourceRecordId &&
      persisted.owner === "hu-persisted" &&
      persisted.presentationMode === "localized",
  );
  const translatedTitle = persisted.fields.finalArchiveTitle ?? "";
  const translatedSummary = persisted.fields.finalSummary ?? "";
  const archiveTitle =
    localized && translatedTitle.trim() ? translatedTitle : document.finalArchiveTitle;
  const archiveSummary =
    localized && translatedSummary.trim() ? translatedSummary : document.finalSummary;

  return (
    <article
      className="ica-public"
      aria-label={t("author.archive.document.aria")}
      data-hu-presentation-mode={localized ? persisted.presentationMode : "original"}
      data-hu-reading-owner={sourceRecordId ? persisted.owner : "browser-native"}
    >
      {metaLabel ? <p className="ica-public__meta">{metaLabel}</p> : null}
      <section className="ica-public__section">
        <h3>
          {archiveTitle.trim()
            ? archiveTitle
            : t("author.archive.document.untitled")}
        </h3>
        <p className="ica-public__meta">
          {document.archiveVersion != null
            ? t("author.archive.document.version", { version: document.archiveVersion })
            : t("author.archive.document.draftPreview")}
          {document.publishedAt
            ? t("author.archive.document.publishedAt", { date: document.publishedAt })
            : ""}
        </p>
        {archiveSummary.trim() ? (
          <p style={{ whiteSpace: "pre-wrap" }}>{archiveSummary}</p>
        ) : null}
        <p className="ica-public__meta">
          {t("author.archive.document.participationStats", {
            signatures: document.participationStatistics.signatureCount,
            support: document.participationStatistics.supportCount,
            reactions: document.participationStatistics.reactionCount,
            allies: document.participationStatistics.activeAllyCount,
          })}
        </p>
      </section>

      <section className="ica-public__section">
        <h3>{t("author.archive.document.lifecycleTimeline")}</h3>
        <ul className="ica-source-panel__list">
          {document.timeline.map((entry) => (
            <li className="ica-source-panel__item" key={entry.stageId}>
              <span className="ica-source-panel__label">
                {resolveLifecycleStageDisplayLabel(entry.stageId, t, undefined, { locale }) ||
                  entry.label}
              </span>
              <p className="ica-source-panel__summary">
                {resolveCivicArchiveTimelineStatusDisplayLabel(entry.status, t)}
                {entry.publishedAt ? ` · ${entry.publishedAt}` : ""}
                {entry.version != null ? ` · v${entry.version}` : ""}
              </p>
            </li>
          ))}
        </ul>
      </section>

      {document.sections.map((section) => {
        const translatedBody = persisted.fields[`section_${section.sectionId}_body`] ?? "";
        const body = localized && translatedBody.trim() ? translatedBody : section.body;
        return (
        <section className="ica-public__section" key={section.sectionId} id={section.sectionId}>
          <h3>{resolveCivicArchiveSectionDisplayLabel(section.sectionId, t)}</h3>
          {body.trim() ? (
            <p style={{ whiteSpace: "pre-wrap" }}>{body}</p>
          ) : (
            <p className="ica-public__meta">{t("author.archive.document.emptySection")}</p>
          )}
          {section.sourceRecordIds.length > 0 ? (
            <p className="ica-public__meta">
              {t("author.archive.document.sources", {
                list: section.sourceRecordIds.join(" · "),
              })}
            </p>
          ) : null}
        </section>
        );
      })}

      <section className="ica-public__section">
        <h3>{t("author.archive.document.completeness")}</h3>
        <p style={{ whiteSpace: "pre-wrap" }}>
          {resolveCivicArchiveCompletenessSummaryDisplay(document.completeness, t)}
        </p>
      </section>

      <p className="ica-public__meta">{t("author.archive.document.disclaimer", { siteName })}</p>
    </article>
  );
}
