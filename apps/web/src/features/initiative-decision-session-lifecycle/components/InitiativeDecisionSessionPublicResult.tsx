"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";

import type {
  DecisionSessionStructuredContent,
  PublicDecisionSessionProjection,
} from "@hu/types";
import { DEFAULT_PLATFORM_LANGUAGE } from "@hu/types";

import { getPublicDecisionSession } from "../../decision-session/api";
import { useControlledLifecyclePreferredTermsLocale } from "../../language/components/useControlledLifecyclePreferredTermsLocale";
import { useHuPersistedOrdinaryFields } from "../../language/use-hu-persisted-ordinary-fields";
import { formatDecisionSessionPublishedDate } from "../format-decision-session-published-date";
import { selectDecisionSessionStructuredForDisplay } from "../decision-session-structured-display";

import "./initiative-decision-session-stage-workspace.css";

function ListSection({ title, items }: { title: string; items: readonly string[] | undefined }) {
  if (!items || items.length === 0) {
    return null;
  }

  return (
    <section className="ids-public__section">
      <h3>{title}</h3>
      <ul>
        {items.map((item, index) => (
          <li key={`${index}:${item}`}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

interface InitiativeDecisionSessionPublicResultProps {
  readonly sessionId: string;
  readonly isPreview?: boolean;
}

/**
 * Public Decision Session result. Localized labels are presentation only.
 * Voting operations keep the canonical option identity on the ballot.
 */
export function InitiativeDecisionSessionPublicResult({
  sessionId,
  isPreview = false,
}: InitiativeDecisionSessionPublicResultProps) {
  const t = useTranslations("initiativeExperience");
  const locale = useControlledLifecyclePreferredTermsLocale();

  const [projection, setProjection] = useState<PublicDecisionSessionProjection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fallbackFields = useMemo(() => {
    const structured = projection?.structuredContent;
    return {
      title: projection?.title ?? "",
      purpose: projection?.purpose ?? "",
      decisionQuestion: projection?.decisionQuestion ?? "",
      structuredContent: structured
        ? JSON.stringify({
            decisionContext: structured.decisionContext,
            objectives: structured.objectives,
            options: structured.options,
            supportingArguments: structured.supportingArguments,
            risks: structured.risks,
            dependencies: structured.dependencies,
            requiredResources: structured.requiredResources,
            suggestedTimeline: structured.suggestedTimeline,
            suggestedParticipants: structured.suggestedParticipants,
            suggestedResponsibleRoles: structured.suggestedResponsibleRoles,
            unresolvedQuestions: structured.unresolvedQuestions,
          })
        : "",
    };
  }, [projection]);
  const persisted = useHuPersistedOrdinaryFields({
    sourceKind: "decision_session",
    sourceRecordId: sessionId,
    fallbackFields,
    fieldOrder: ["title", "purpose", "decisionQuestion", "structuredContent"],
  });
  const localized =
    persisted.owner === "hu-persisted" && persisted.presentationMode === "localized";

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const result = await getPublicDecisionSession(sessionId);
        if (!cancelled) {
          setProjection(result);
          setError(null);
        }
      } catch {
        if (!cancelled) {
          setError(t("author.decisionSession.public.loadFailed"));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [sessionId, t]);

  if (error) {
    return <p className="ids-source-panel__empty">{error}</p>;
  }

  if (!projection) {
    return <p className="ids-source-panel__empty">{t("author.decisionSession.public.loading")}</p>;
  }

  const canonicalStructured: DecisionSessionStructuredContent | null = projection.structuredContent;
  // Scalars stay on the translated bag. Empty or unusable structuredContent
  // falls back to the canonical lists without hiding title, purpose, or question.
  const structured = selectDecisionSessionStructuredForDisplay({
    localizationComplete: localized,
    localizedStructuredJson: persisted.fields.structuredContent,
    canonicalStructured,
  });
  const purpose = localized
    ? structured?.decisionContext?.trim() || persisted.fields.purpose || projection.purpose
    : canonicalStructured?.decisionContext || projection.purpose;
  const proseFields: Array<{ key: string; label: string; value: string }> = [
    {
      key: "title",
      label: t("author.decisionSession.fields.title"),
      value: localized ? persisted.fields.title || projection.title : projection.title,
    },
    { key: "purpose", label: t("author.decisionSession.fields.context"), value: purpose },
    {
      key: "decisionQuestion",
      label: t("author.decisionSession.fields.question"),
      value: localized
        ? persisted.fields.decisionQuestion || projection.decisionQuestion
        : projection.decisionQuestion,
    },
  ];
  const contentLanguage = localized ? persisted.activeLanguage : DEFAULT_PLATFORM_LANGUAGE;

  return (
    <article
      className="ids-public"
      aria-label={t("author.decisionSession.public.aria")}
      data-hu-presentation-mode={persisted.presentationMode}
      data-hu-reading-owner={persisted.owner}
      lang={contentLanguage}
      data-hu-content-lang={contentLanguage}
    >
      {isPreview ? (
        <p className="ids-public__meta">{t("author.decisionSession.public.previewMeta")}</p>
      ) : null}
      <section className="ids-public__section">
        {proseFields.map(({ key, label, value }) => {
          const trimmed = value?.trim() ?? "";
          if (!trimmed) {
            return null;
          }
          return (
            <div key={key} className="hu-public-translated-field">
              <h4>{label}</h4>
              <p>{trimmed}</p>
            </div>
          );
        })}
        <p className="ids-public__meta">
          {t("author.decisionSession.public.publishedMeta", {
            date:
              formatDecisionSessionPublishedDate(projection.publishedAt, locale) ?? "—",
            steward: projection.stewardDisplayName,
          })}
        </p>
      </section>

      <ListSection title={t("author.decisionSession.sections.objectives")} items={structured?.objectives} />
      <ListSection title={t("author.decisionSession.sections.options")} items={structured?.options} />
      <ListSection
        title={t("author.decisionSession.sections.arguments")}
        items={structured?.supportingArguments}
      />
      <ListSection title={t("author.decisionSession.sections.risks")} items={structured?.risks} />
      <ListSection
        title={t("author.decisionSession.sections.requiredResources")}
        items={structured?.requiredResources}
      />

      {structured?.suggestedTimeline ? (
        <section className="ids-public__section">
          <h3>{t("author.decisionSession.sections.timeline")}</h3>
          <p>{structured.suggestedTimeline}</p>
        </section>
      ) : null}

      <ListSection
        title={t("author.decisionSession.sections.roles")}
        items={structured?.suggestedResponsibleRoles}
      />

      {projection.traceability ? (
        <section className="ids-public__section">
          <h3>{t("author.decisionSession.sections.traceability")}</h3>
          <p>
            {t("author.decisionSession.public.traceabilityFromPetition", {
              petitionVersion: projection.traceability.petitionVersion,
              revisionClause:
                Number.isInteger(projection.traceability.revisionVersion) &&
                projection.traceability.revisionVersion >= 1
                  ? t("author.decisionSession.public.revisionClause", {
                      revisionVersion: projection.traceability.revisionVersion,
                    })
                  : "",
              participants: projection.traceability.participantSignatures,
              members: projection.traceability.memberSignatures,
              visitors: projection.traceability.visitorSignals,
            })}
          </p>
        </section>
      ) : projection.relatedPetitionContext ? (
        <section className="ids-public__section">
          <h3>{t("author.decisionSession.sections.supportingPetition")}</h3>
          <p>
            {t("author.decisionSession.public.supportingPetitionSummary", {
              title: projection.relatedPetitionContext.title,
              participants: projection.relatedPetitionContext.participantSignatures,
              members: projection.relatedPetitionContext.memberSignatures,
              visitors: projection.relatedPetitionContext.visitorSignals,
            })}
          </p>
        </section>
      ) : null}
    </article>
  );
}
