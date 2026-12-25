import {
  normalizeLanguageRegistryLocaleKey,
  type LocalizationContentStatus,
  type LocalizationLanguagePlan,
  type LocalizationSynchronizationPlan,
} from "@hu/types";

type ContentPage = { readonly report: LocalizationContentStatus; readonly number: number };

export type ContentCheck = {
  readonly locale: string;
  readonly page?: ContentPage;
  readonly failed?: true;
  readonly invalidated?: true;
};

export type ContentChecks = Readonly<Record<string, ContentCheck>>;
export type ContentCheckAction = "first" | "next" | "recheck";

export function sameContentLocale(a: string, b: string) {
  return normalizeLanguageRegistryLocaleKey(a) === normalizeLanguageRegistryLocaleKey(b);
}

export function canCheckContent(language: LocalizationLanguagePlan) {
  return !["disabled", "frozen", "not_applicable"].includes(language.content.status);
}

export function contentCheckIsStale(check: ContentCheck, now: number) {
  return Boolean(
    check.page &&
    (check.failed || check.invalidated || Date.parse(check.page.report.expiresAt) <= now),
  );
}

export function reconcileContentChecks(
  checks: ContentChecks,
  overview: LocalizationSynchronizationPlan,
): ContentChecks {
  const activeChecks: Record<string, ContentCheck> = {};
  for (const language of overview.languages) {
    const check = checks[language.languageId];
    if (!check || !sameContentLocale(check.locale, language.locale)) continue;
    const report = check.page?.report;
    const newerActivation =
      report &&
      Date.parse(overview.checkedAt) > Date.parse(report.checkedAt) &&
      (language.activation.updatedAt !== report.activation.updatedAt ||
        language.activation.status !== report.activation.status);
    // UI catalog/source changes don't affect an independent content measurement.
    // Changes in eligibility or newer conflicting activation evidence do.
    activeChecks[language.languageId] =
      report && (!canCheckContent(language) || newerActivation)
        ? { ...check, invalidated: true }
        : check;
  }
  return activeChecks;
}

export function invalidateContentChecks(checks: ContentChecks): ContentChecks {
  return Object.fromEntries(
    Object.entries(checks).map(([id, check]) => [id, { ...check, invalidated: true }]),
  );
}
