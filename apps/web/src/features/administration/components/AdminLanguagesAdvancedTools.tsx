"use client";

import { AdminContentTranslationsPanel } from "./AdminContentTranslationsPanel";
import { LocalizationGeminiPricingSettings } from "./LocalizationGeminiPricingSettings";
import { LOCALIZATION_PRICING_SAVED_EVENT } from "../admin-languages-sections";

export function AdminLanguagesAdvancedTools({ busy }: { readonly busy: boolean }) {
  return (
    <>
      <AdminContentTranslationsPanel />
      <LocalizationGeminiPricingSettings
        busy={busy}
        onSaved={() => window.dispatchEvent(new Event(LOCALIZATION_PRICING_SAVED_EVENT))}
      />
    </>
  );
}
