"use client";

import type { ContentTranslationSourceKind } from "@hu/types";
import { useTranslations } from "next-intl";

import { PublicTranslatedFields } from "./PublicTranslatedFields";
import { CIVIC_TRANSLATION_FIELD_META } from "../civic-translation-field-meta";
import {
  OMIT_FROM_PUBLIC_TRANSLATED_FIELDS,
  PUBLIC_FIELD_LABEL_KEYS,
} from "../public-field-label-keys";

export { OMIT_FROM_PUBLIC_TRANSLATED_FIELDS, PUBLIC_FIELD_LABEL_KEYS };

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
  const omitted = new Set(OMIT_FROM_PUBLIC_TRANSLATED_FIELDS[sourceKind] ?? []);
  const order = (fieldOrder ?? [...meta.fieldOrder]).filter((key) => !omitted.has(key));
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
