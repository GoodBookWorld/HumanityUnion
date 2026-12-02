/**
 * Admin Languages actions column + Edit form viewport.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const webSrc = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function read(relativePath: string): string {
  return readFileSync(path.resolve(webSrc, relativePath), "utf8");
}

describe("Admin Languages actions layout", () => {
  it("1–2. ACTIONS column has a stable width and does not break labels per character", () => {
    const css = read("features/administration/components/admin-languages.css");
    assert.match(css, /admin-languages__actions-col[\s\S]*min-width:\s*12\.5rem/);
    assert.match(css, /\.admin-languages__row-actions\s*\{[^}]*flex-direction:\s*column/s);
    assert.match(
      css,
      /\.admin-languages__row-actions \.hu-button\s*\{[^}]*overflow-wrap:\s*normal/s,
    );
    assert.match(css, /\.admin-languages__row-actions \.hu-button\s*\{[^}]*word-break:\s*normal/s);
    assert.doesNotMatch(css, /admin-languages__row-actions[\s\S]*overflow-wrap:\s*anywhere/);
    assert.doesNotMatch(css, /admin-languages__actions-col[\s\S]*word-break:\s*break-all/);
  });

  it("3–6. Edit selects the row, opens the same form, and scrolls it into view", () => {
    const section = read("features/administration/components/AdminLanguagesSection.tsx");
    assert.match(section, /function openEdit\(row: LanguageRegistryAdmin\)/);
    assert.match(section, /setEditingId\(row\.languageId\)/);
    assert.match(section, /setForm\(toForm\(row\)\)/);
    assert.match(section, /editingId \? "Edit language"/);
    assert.match(section, /ref=\{formRef\}/);
    assert.match(section, /scrollIntoView\(\{\s*block:\s*"start"/);
    assert.match(section, /useLayoutEffect\(\(\) => \{[\s\S]*editingId/);
    assert.equal((section.match(/aria-label=\{editingId \? "Edit language"/g) ?? []).length, 1);
  });

  it("7. PWA persisted reading stays bound to the selected row, not forced on", () => {
    const section = read("features/administration/components/AdminLanguagesSection.tsx");
    assert.match(section, /pwaPersistedReadingEnabled:\s*row\.pwaPersistedReadingEnabled/);
    assert.match(section, /checked=\{form\.pwaPersistedReadingEnabled\}/);
    assert.doesNotMatch(section, /pwaPersistedReadingEnabled:\s*true/);
  });

  it("8. Readiness still uses the authenticated read-only endpoint", () => {
    const section = read("features/administration/components/AdminLanguagesSection.tsx");
    const api = read("features/administration/admin-languages-api.ts");
    const readinessFn = section.slice(
      section.indexOf("async function handleCheckReadiness"),
      section.indexOf("async function handleActivateLocalization"),
    );
    assert.match(readinessFn, /fetchAdminLanguageLocalizationReadiness\(row\.languageId\)/);
    assert.match(api, /\/localization-readiness/);
    assert.doesNotMatch(readinessFn, /activateAdminLanguageLocalization/);
  });

  it("9. active Resume posts activation; Refresh status does not", () => {
    const section = read("features/administration/components/AdminLanguagesSection.tsx");
    assert.match(section, /helpLabel="Resume"/);
    assert.match(section, /onActivate=\{\(\) => void handleActivateLocalization\(selectedRow\)\}/);
    assert.match(section, /status === "waiting_for_data"/);
    assert.match(section, /onRefresh=\{\(\) => void handleRefreshActivation\(selectedRow\)\}/);
    assert.doesNotMatch(section, /Resume \/ Refresh/);
  });

  it("10. readiness labels public WEB_UI separately from author workspace completeness", () => {
    const section = read("features/administration/components/AdminLanguagesSection.tsx");
    assert.match(section, /Public interface &amp; platform catalog/);
    assert.match(section, /Data ready: \{yesNo\(report\.webUi\.dataReady\)\}/);
    assert.match(section, /Author and steward workspace/);
    assert.doesNotMatch(section, /<div>WEB_UI missing=/);
  });

  it("11. catalog pack actions reuse the existing Admin import contract", () => {
    const section = read("features/administration/components/AdminLanguagesSection.tsx");
    const api = read("features/administration/admin-languages-api.ts");
    assert.match(section, /Download public catalog/);
    assert.match(section, /Download full catalog/);
    assert.match(section, /Import catalog/);
    assert.match(section, /Publish on import/);
    assert.match(section, /This file is for/);
    assert.match(api, /\/preparation\?scope=/);
    assert.match(api, /method: "PUT"/);
    assert.doesNotMatch(section, /locale === ["']ka["']|locale === ["']he["']/);
    assert.doesNotMatch(api, /GEMINI_API_KEY|generateContent|content_translations/);
  });

  it("12. every languages action has help and catalog stays outside readiness", () => {
    const section = read("features/administration/components/AdminLanguagesSection.tsx");
    const panel = read("features/administration/components/AdminContentTranslationsPanel.tsx");
    const css = read("features/administration/components/admin-languages.css");
    const help = read("features/administration/components/AdminHelpTip.tsx");
    for (const label of [
      "Add Language",
      "Refresh",
      "Create language",
      "Save changes",
      "Cancel",
      "Edit",
      "Readiness",
      "Activate Localization",
      "Resume",
      "Refresh status",
      "Check catalog pack",
      "Add missing translations",
      "Preview selected translations",
      "Update selected translations",
      "Download public catalog",
      "Download full catalog",
      "Download published catalog",
      "Import catalog",
    ]) {
      assert.match(section, new RegExp(`"${label}"`));
    }
    assert.match(section, /"Enable"/);
    assert.match(section, /"Disable"/);
    assert.match(panel, /helpLabel="Check content translations"/);
    assert.match(panel, /helpLabel="Update content translations"/);
    assert.match(panel, /25 sources/);
    assert.match(panel, /20 passes/);
    assert.match(section, /This replaces the locale's catalog/);
    assert.match(section, /Catalog management/);
    assert.doesNotMatch(section, /detailsOpen \? \(\s*<WebUiPackWorkflow/);
    assert.match(css, /grid-template-columns: repeat\(auto-fit, minmax\(14rem, 1fr\)\)/);
    assert.match(css, /padding-inline-start/);
    assert.match(css, /admin-help:hover/);
    assert.match(css, /admin-help:focus-within/);
    assert.match(css, /admin-help--open/);
    assert.match(help, /aria-label=\{`Help: \$\{label\}`\}/);
    assert.match(help, /event.key === "Escape"/);
    assert.match(help, /type="button"/);
  });

  it("alias field placeholder is example text, not a stored Georgian alias list", () => {
    const section = read("features/administration/components/AdminLanguagesSection.tsx");
    assert.match(section, /placeholder="zh-TW, zh-HK"/);
    assert.match(section, /aliasesText:\s*row\.aliases\.join\(", "\)/);
  });
});
