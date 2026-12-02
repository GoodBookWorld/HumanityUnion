/**
 * Pack 08I.9 / Unify Ordinary Public Reading — Lifecycle record card.
 *
 * Ordinary visible reading uses canonical/fallback fields only.
 * Do not asynchronously resolve or apply CT into visible DOM.
 * PublicTranslatedFields / CivicPublicTranslatedSection already own
 * stable canonical presentation (Pack 1).
 *
 * Status: statusCode → semantic label; never raw i18n keys or Title-Case enums as keys.
 */

"use client";

import Link from "next/link";
import { type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";

import type { ContentTranslationSourceKind, PublicInitiativeLifecycleRecordItem } from "@hu/types";
import { DEFAULT_PLATFORM_LANGUAGE } from "@hu/types";

import { CivicPublicTranslatedSection, PublicTranslatedFields } from "../../language";
import { CollectiveDecisionSystemMessages } from "../../initiative-collective-decision-lifecycle/components/CollectiveDecisionSystemMessages";
import {
  collectiveDecisionOutcomeMessageKey,
  collectiveDecisionOutcomeNeedsCounts,
} from "../../initiative-collective-decision-lifecycle/collective-decision-system-messages";
import { CIVIC_TRANSLATION_FIELD_META } from "../../language/civic-translation-field-meta";
import {
  formatInitiativeExperienceDate,
  resolveInitiativeStatusDisplayLabel,
  resolveLifecycleStateDisplayLabel,
  resolvePresentationStatusDisplayLabel,
} from "../initiative-experience-i18n";
import { looksLikeRawI18nKey } from "../normalize-initiative-status-code";
import { lifecycleRecordUsesWarmTranslation } from "../lifecycle-record-warm-matrix";

type CivicWarmKind = keyof typeof CIVIC_TRANSLATION_FIELD_META;

const TITLE_SUMMARY_KINDS = new Set<string>([
  "collaborative_analysis",
  "petition",
  "implementation_commitment",
  "public_impact",
  "civic_archive",
  "decision_session",
  "collective_decision",
]);

/** Pack 02G kinds that use PublicTranslatedFields (not CIVIC_TRANSLATION_FIELD_META). */
const PUBLIC_TRANSLATED_TITLE_SUMMARY_KINDS = new Set<string>([
  "collaborative_analysis",
  "petition",
]);

function isCivicWarmKind(value: string | undefined): value is CivicWarmKind {
  return Boolean(value && value in CIVIC_TRANSLATION_FIELD_META);
}

function resolveRecordStatusLabel(
  record: PublicInitiativeLifecycleRecordItem,
  t: (key: string, values?: Record<string, string | number | Date>) => string,
): string | undefined {
  const code = record.statusCode?.trim() || record.status?.trim();
  if (!code) {
    return undefined;
  }

  const candidates = [
    resolveInitiativeStatusDisplayLabel(code, t),
    resolveLifecycleStateDisplayLabel(code, t),
    resolvePresentationStatusDisplayLabel(code, t),
  ];

  for (const candidate of candidates) {
    if (
      candidate &&
      candidate !== code &&
      !looksLikeRawI18nKey(candidate) &&
      candidate.replaceAll("_", " ").toLowerCase() !== code.replaceAll("_", " ").toLowerCase()
    ) {
      // Prefer a clearly localized / humanized label over the raw code.
      return candidate;
    }
  }

  // Last resort: humanize without exposing namespaced keys.
  const humanized = code.replaceAll("_", " ");
  return looksLikeRawI18nKey(humanized) ? undefined : humanized;
}

function InitiativeRecordBody({
  record,
}: {
  record: PublicInitiativeLifecycleRecordItem;
}) {
  const titleForDisplay = record.title;
  const summaryForDisplay = record.summary ?? "";
  return (
    <div
      className="pie-record__canonical-reading"
      lang={DEFAULT_PLATFORM_LANGUAGE}
      data-hu-content-lang={DEFAULT_PLATFORM_LANGUAGE}
      data-hu-reading-owner="browser-native"
    >
      <h3>{titleForDisplay}</h3>
      {summaryForDisplay ? <p>{summaryForDisplay}</p> : null}
    </div>
  );
}

function CatalogOrCanonicalTitle({
  record,
}: {
  record: PublicInitiativeLifecycleRecordItem;
}) {
  const t = useTranslations("initiativeExperience");
  if (record.titleCode === "version" && record.titleVersion != null) {
    return <h3>{t("common.versionN", { version: record.titleVersion })}</h3>;
  }
  if (record.titleCode) {
    const key = `lifecycleRecordTitles.${record.titleCode}`;
    try {
      const localized = t(key);
      if (localized.trim() && !looksLikeRawI18nKey(localized) && localized !== key) {
        return <h3>{localized}</h3>;
      }
    } catch {
      // fall through
    }
  }
  // Pack 08I.15 — synthetic/WEB_UI titles only; CIVIC_CONTENT titles render via
  // PublicTranslatedFields / CivicPublicTranslatedSection in the card body.
  if (!record.sourceKind || record.sourceKind === "lifecycle_stage") {
    const catalogFallbackTitle = record.title;
    return <h3>{catalogFallbackTitle}</h3>;
  }
  return null;
}

function resolveRecordSummary(
  record: PublicInitiativeLifecycleRecordItem,
  t: (key: string, values?: Record<string, string | number | Date>) => string,
): string | undefined {
  if (record.summaryCode === "published_proposals_count" && record.summaryCount != null) {
    return t("lifecycleRecordSummaries.published_proposals_count", {
      count: record.summaryCount,
    });
  }
  if (record.summaryCode) {
    const key = `lifecycleRecordSummaries.${record.summaryCode}`;
    try {
      const localized = t(key);
      if (localized.trim() && !looksLikeRawI18nKey(localized) && localized !== key) {
        return localized;
      }
    } catch {
      // fall through
    }
    const titleKey = `lifecycleRecordTitles.${record.summaryCode}`;
    try {
      const localized = t(titleKey);
      if (localized.trim() && !looksLikeRawI18nKey(localized) && localized !== titleKey) {
        return localized;
      }
    } catch {
      // fall through
    }
  }
  return record.summary;
}

function resolveRecordDetail(
  record: PublicInitiativeLifecycleRecordItem,
  t: (key: string, values?: Record<string, string | number | Date>) => string,
): string | undefined {
  if (record.detailCode === "version" && record.detailVersion != null) {
    return t("common.versionN", { version: record.detailVersion });
  }
  return record.detail;
}

function CollectiveDecisionCardOutcome({
  record,
}: {
  record: PublicInitiativeLifecycleRecordItem;
}) {
  const t = useTranslations("initiativeExperience");
  const outcome = record.systemOutcome;
  if (!outcome) {
    const canonical = record.summary?.trim() ?? "";
    if (!canonical) {
      return null;
    }
    return (
      <p dir="auto" data-hu-system-message="collective-decision-outcome">
        {canonical}
      </p>
    );
  }
  const counts = collectiveDecisionOutcomeNeedsCounts(outcome.code)
    ? {
        support: outcome.support,
        doNotSupport: outcome.doNotSupport,
        abstain: outcome.abstain,
      }
    : undefined;
  const outcomeText = counts
    ? t(collectiveDecisionOutcomeMessageKey(outcome.code, outcome.final), counts)
    : t(collectiveDecisionOutcomeMessageKey(outcome.code, outcome.final));
  return (
    <CollectiveDecisionSystemMessages
      outcomeLabel={t("author.collectiveDecision.public.outcomeSummaryLabel")}
      outcomeText={outcomeText}
      transparencyLabel=""
      transparencyText=""
      showTransparency={false}
    />
  );
}

export function LifecycleTranslatedRecordCard({
  record,
  suppressPublicLinks = false,
}: {
  record: PublicInitiativeLifecycleRecordItem;
  suppressPublicLinks?: boolean;
}) {
  const t = useTranslations("initiativeExperience");
  const locale = useLocale();
  const statusLabel = resolveRecordStatusLabel(record, t);
  const detailLabel = resolveRecordDetail(record, t);
  const summaryLabel = resolveRecordSummary(record, t);
  const sourceKind = record.sourceKind;

  const meta = (
    <p className="pie-record__meta">
      {[statusLabel, record.authorDisplayName, detailLabel].filter(Boolean).join(" · ")}
      {record.updatedAt ? ` · ${formatInitiativeExperienceDate(locale, record.updatedAt)}` : ""}
    </p>
  );

  let body: ReactNode;
  if (sourceKind === "initiative") {
    body = (
      <>
        <InitiativeRecordBody record={record} />
        {meta}
      </>
    );
  } else if (sourceKind && PUBLIC_TRANSLATED_TITLE_SUMMARY_KINDS.has(sourceKind)) {
    body = (
      <>
        <PublicTranslatedFields
          sourceKind={sourceKind as "collaborative_analysis" | "petition"}
          sourceRecordId={record.recordId}
          fieldOrder={["title", "summary"]}
          fieldLabels={{
            title: t("lifecycleRecordFields.title"),
            summary: t("lifecycleRecordFields.summary"),
          }}
          fallbackFields={{
            title: record.title,
            summary: record.summary ?? "",
          }}
          className="pie-record__translated"
        />
        {meta}
      </>
    );
  } else if (sourceKind === "initiative_revision") {
    body = (
      <>
        <CivicPublicTranslatedSection
          sourceKind="initiative_revision"
          sourceRecordId={record.recordId}
          fallbackFields={{
            revisionSummary: record.summary ?? record.title,
            title: record.title,
            description: record.summary ?? "",
            changes: record.detail ?? "",
          }}
          fieldOrder={["revisionSummary", "title", "description"]}
          className="pie-record__translated"
        />
        {meta}
      </>
    );
  } else if (isCivicWarmKind(sourceKind) && TITLE_SUMMARY_KINDS.has(sourceKind)) {
    const fallbackFields: Record<string, string> = {
      title: record.title,
    };
    if (record.summary) {
      fallbackFields.summary = record.summary;
      if (sourceKind === "decision_session") {
        fallbackFields.purpose = record.summary;
        fallbackFields.decisionQuestion = record.title;
      }
      if (sourceKind === "collective_decision") {
        fallbackFields.question = record.title;
      }
    }

    const fieldOrder =
      sourceKind === "decision_session"
        ? (["title", "purpose"] as const)
        : sourceKind === "collective_decision"
          ? (["question"] as const)
          : sourceKind === "implementation_tracking"
            ? (["summary", "currentStage"] as const)
            : (["title", "summary"] as const);

    body = (
      <>
        <CivicPublicTranslatedSection
          sourceKind={sourceKind}
          sourceRecordId={record.recordId}
          fallbackFields={fallbackFields}
          fieldOrder={[...fieldOrder]}
          className="pie-record__translated"
        />
        {sourceKind === "collective_decision" ? (
          <CollectiveDecisionCardOutcome record={record} />
        ) : null}
        {meta}
      </>
    );
  } else if (sourceKind === "implementation_tracking") {
    body = (
      <>
        <CivicPublicTranslatedSection
          sourceKind="implementation_tracking"
          sourceRecordId={record.recordId}
          fallbackFields={{
            summary: record.title,
            currentStage: record.detail ?? record.status ?? "",
            notes: record.summary ?? "",
          }}
          fieldOrder={["summary", "currentStage", "notes"]}
          className="pie-record__translated"
        />
        {meta}
      </>
    );
  } else if (sourceKind === "official_response") {
    body = (
      <>
        <CivicPublicTranslatedSection
          sourceKind="official_response"
          sourceRecordId={record.recordId}
          fallbackFields={{
            subject: record.title,
            summary: record.summary ?? "",
          }}
          fieldOrder={["subject", "summary"]}
          className="pie-record__translated"
        />
        {meta}
      </>
    );
  } else if (sourceKind === "improvement_proposal") {
    body = (
      <>
        <CivicPublicTranslatedSection
          sourceKind="improvement_proposal"
          sourceRecordId={record.recordId}
          fallbackFields={{
            proposedChange: record.title,
            rationale: record.summary ?? "",
            currentIssue: record.summary ?? "",
            targetSection: record.detail ?? "",
          }}
          fieldOrder={["targetSection", "proposedChange", "rationale"]}
          className="pie-record__translated"
        />
        {meta}
      </>
    );
  } else {
    body = (
      <>
        <CatalogOrCanonicalTitle record={record} />
        {record.systemOutcome ? (
          <CollectiveDecisionCardOutcome record={record} />
        ) : summaryLabel ? (
          <p>{summaryLabel}</p>
        ) : null}
        {meta}
      </>
    );
  }

  if (record.publicHref && !suppressPublicLinks) {
    return (
      <article className="pie-record" data-source-kind={sourceKind ?? "synthetic"}>
        <Link href={record.publicHref}>{body}</Link>
      </article>
    );
  }

  return (
    <article className="pie-record" data-source-kind={sourceKind ?? "synthetic"}>
      {body}
    </article>
  );
}

export { lifecycleRecordUsesWarmTranslation };

export type { ContentTranslationSourceKind };
