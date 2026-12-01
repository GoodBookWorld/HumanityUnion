"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";

import type {
  InitiativePublicImpactParticipationStatistics,
  InitiativePublicImpactReportSection,
} from "@hu/types";

import { useHuPersistedOrdinaryFields } from "../../language/use-hu-persisted-ordinary-fields";
import { resolvePublicImpactSectionDisplayLabel } from "../../public-initiative-experience/initiative-experience-i18n";

/**
 * Initiative Lifecycle — Part L, Section 12. Shared Public Impact Report
 * renderer used by both Draft Preview and the published Public Result —
 * same component, different data source.
 */
export function InitiativePublicImpactReportRenderer({
  title,
  sections,
  participationStatistics,
  metaLabel,
  sourceRecordId,
}: {
  readonly title: string;
  readonly sections: readonly InitiativePublicImpactReportSection[];
  readonly participationStatistics: InitiativePublicImpactParticipationStatistics;
  readonly metaLabel?: string;
  /** Published report id. Draft preview omits this and stays canonical. */
  readonly sourceRecordId?: string;
}) {
  const t = useTranslations("initiativeExperience");
  const fallbackFields = useMemo(() => {
    const fields: Record<string, string> = {
      title,
      summary: sections.find((section) => section.body.trim())?.body ?? "",
    };
    for (const section of sections) {
      if (section.title.trim()) {
        fields[`section_${section.sectionId}_title`] = section.title;
      }
      if (section.body.trim()) {
        fields[`section_${section.sectionId}_body`] = section.body;
      }
    }
    return fields;
  }, [sections, title]);
  const persisted = useHuPersistedOrdinaryFields({
    sourceKind: "public_impact",
    sourceRecordId: sourceRecordId ?? "",
    fallbackFields,
    fieldOrder: Object.keys(fallbackFields),
  });
  const localized = Boolean(
    sourceRecordId &&
      persisted.owner === "hu-persisted" &&
      persisted.presentationMode === "localized",
  );
  const translatedReportTitle = persisted.fields.title ?? "";
  const displayTitle = localized && translatedReportTitle.trim() ? translatedReportTitle : title;

  return (
    <article
      className="ipi-public"
      aria-label={t("author.publicImpact.report.aria")}
      data-hu-presentation-mode={localized ? persisted.presentationMode : "original"}
      data-hu-reading-owner={sourceRecordId ? persisted.owner : "browser-native"}
    >
      {metaLabel ? <p className="ipi-public__meta">{metaLabel}</p> : null}
      <section className="ipi-public__section">
        <h3>
          {displayTitle.trim()
            ? displayTitle
            : t("lifecycleRecordTitles.public_impact_report")}
        </h3>
        <p className="ipi-public__meta">
          {t("author.publicImpact.report.participationStats", {
            signatures: participationStatistics.signatureCount,
            support: participationStatistics.supportCount,
            reactions: participationStatistics.reactionCount,
            allies: participationStatistics.activeAllyCount,
          })}
        </p>
      </section>
      {sections.map((section) => {
        const semanticHeading = resolvePublicImpactSectionDisplayLabel(section.sectionId, t);
        const translatedTitle = localized
          ? persisted.fields[`section_${section.sectionId}_title`]
          : "";
        const heading =
          semanticHeading && semanticHeading !== section.sectionId
            ? semanticHeading
            : translatedTitle?.trim() ||
              section.title.trim() ||
              semanticHeading ||
              t("author.publicImpact.report.untitled");
        const translatedBody = persisted.fields[`section_${section.sectionId}_body`] ?? "";
        const body = localized && translatedBody.trim() ? translatedBody : section.body;
        return (
        <section className="ipi-public__section" key={section.sectionId}>
          <h3>{heading}</h3>
          {body.trim() ? (
            <p style={{ whiteSpace: "pre-wrap" }}>{body}</p>
          ) : (
            <p className="ipi-public__meta">{t("author.publicImpact.report.emptySection")}</p>
          )}
          {section.evidenceReferences.length > 0 ? (
            <p className="ipi-public__meta">
              {t("author.publicImpact.report.evidence", {
                refs: section.evidenceReferences.join(" · "),
              })}
            </p>
          ) : null}
        </section>
        );
      })}
    </article>
  );
}
