"use client";

import type { ContentTranslationSourceKind } from "@hu/types";
import { useTranslations } from "next-intl";

import { PublicTranslatedFields } from "./PublicTranslatedFields";
import { CIVIC_TRANSLATION_FIELD_META } from "../civic-translation-field-meta";

/**
 * Public system headings. Author prose stays on Content Translation.
 * Keys already in the catalog are reused. approvedAction and currentStage
 * are the public labels that had no matching catalog entry.
 */
const PUBLIC_FIELD_LABEL_KEYS: Partial<Record<string, Readonly<Record<string, string>>>> = {
  implementation_commitment: {
    title: "author.commitment.fields.title",
    summary: "author.commitment.fields.summary",
    approvedAction: "author.commitment.public.approvedAction",
    priority: "author.commitment.fields.priority",
  },
  implementation_tracking: {
    summary: "author.tracking.fields.summary",
    approvedAction: "author.tracking.public.approvedAction",
    currentStage: "author.tracking.public.currentStage",
  },
};

type CivicWarmSourceKind = keyof typeof CIVIC_TRANSLATION_FIELD_META;

export interface CivicPublicTranslatedSectionProps {
  readonly sourceKind: CivicWarmSourceKind;
  readonly sourceRecordId: string;
  readonly fallbackFields: Record<string, string>;
  readonly className?: string;
  /** Subset of allowlisted fields to render (defaults to full allowlist order). */
  readonly fieldOrder?: readonly string[];
}

/**
 * Pack 02G Task 05 — cache-first civic translated display.
 * Does not call POST /generate (Task 04 warm is the generation path).
 */
export function CivicPublicTranslatedSection({
  sourceKind,
  sourceRecordId,
  fallbackFields,
  className,
  fieldOrder,
}: CivicPublicTranslatedSectionProps) {
  const t = useTranslations("initiativeExperience");
  const meta = CIVIC_TRANSLATION_FIELD_META[sourceKind];
  const order = fieldOrder ?? [...meta.fieldOrder];
  const catalogLabels = PUBLIC_FIELD_LABEL_KEYS[sourceKind];
  const fieldLabels = Object.fromEntries(
    order.map((key) => {
      const catalogKey = catalogLabels?.[key];
      const fallback = meta.fieldLabels[key as keyof typeof meta.fieldLabels] ?? key;
      return [key, catalogKey ? t(catalogKey) : fallback];
    }),
  );

  return (
    <PublicTranslatedFields
      sourceKind={sourceKind as ContentTranslationSourceKind}
      sourceRecordId={sourceRecordId}
      fieldOrder={order}
      fieldLabels={fieldLabels}
      fallbackFields={fallbackFields}
      className={["hu-civic-public-translated-section", className]
        .filter(Boolean)
        .join(" ")}
      enableOnDemandGenerate={false}
    />
  );
}
