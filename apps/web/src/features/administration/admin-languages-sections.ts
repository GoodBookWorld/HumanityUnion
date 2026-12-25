export const ADMIN_LANGUAGE_SECTIONS = [
  { id: "localization-center", label: "Localization Center" },
  { id: "language-settings", label: "Language Settings" },
  { id: "advanced-localization-tools", label: "Advanced Localization Tools" },
] as const;

export type AdminLanguageSectionId = (typeof ADMIN_LANGUAGE_SECTIONS)[number]["id"];

const HASH_ALIASES: Readonly<Record<string, AdminLanguageSectionId>> = {
  "localization-center": "localization-center",
  "localization-issues": "localization-center",
  "localization-approvals": "localization-center",
  "language-settings": "language-settings",
  "advanced-localization-tools": "advanced-localization-tools",
  "gemini-pricing": "advanced-localization-tools",
};

export function resolveAdminLanguageSection(hash: string): AdminLanguageSectionId {
  const key = hash.replace(/^#/, "");
  return HASH_ALIASES[key] ?? "localization-center";
}

export function adminLanguageSectionHref(id: AdminLanguageSectionId): string {
  return `/admin/languages#${id}`;
}

export const LOCALIZATION_PRICING_SAVED_EVENT = "hu-localization-pricing-saved";
