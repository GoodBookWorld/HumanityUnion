import type { LanguageActivationJobRecord, LanguageRegistryRecord } from "@hu/types";
import { emptyPendingDomains } from "../../../src/modules/language/language-localization-activation/language-activation-job.domains.js";

export const now = "2026-12-25T02:34:58.138Z";

export function statusFixture(locale: string) {
  const record: LanguageRegistryRecord = {
    languageId: `${locale}-id`, locale, languageCode: locale, enabled: true, contentTranslationEnabled: true,
    englishName: locale, nativeName: locale, textDirection: "ltr", fallbackLocale: "en", uiTranslationStatus: "complete",
    searchEnabled: true, seoIndexingEnabled: false, pwaPersistedReadingEnabled: false,
    aliases: [], providerMappings: {}, createdAt: now, updatedAt: now,
  };
  const domains = emptyPendingDomains();
  const job: LanguageActivationJobRecord = {
    jobId: `${locale}-1`, languageId: record.languageId, locale, generation: 1, status: "running",
    domains: {
      ...domains, webUi: { ...domains.webUi, status: "ready", dataReady: true },
      brand: { ...domains.brand, status: "ready" },
      terminology: { ...domains.terminology, status: "ready" },
      controlledVocabulary: { ...domains.controlledVocabulary, status: "ready" },
      ct: { ...domains.ct, status: "in_progress", failed: 3, remainingWorkItems: 7 },
    },
    lastError: null, diagnosticSummary: "original activation diagnostics", createdAt: now, updatedAt: now,
    startedAt: now, completedAt: null, createdByParticipantId: null,
    searchEnabledSnapshot: true, seoIndexingEnabledSnapshot: false,
  };
  return { record, job };
}
