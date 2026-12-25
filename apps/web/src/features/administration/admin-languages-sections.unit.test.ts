import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  ADMIN_LANGUAGE_SECTIONS,
  resolveAdminLanguageSection,
} from "./admin-languages-sections";

const here = path.dirname(fileURLToPath(import.meta.url));

describe("Admin languages section navigation", () => {
  it("defaults to Localization Center and maps future notification hashes", () => {
    assert.deepEqual(
      ADMIN_LANGUAGE_SECTIONS.map(({ id }) => id),
      ["localization-center", "language-settings", "advanced-localization-tools"],
    );
    assert.equal(resolveAdminLanguageSection(""), "localization-center");
    assert.equal(resolveAdminLanguageSection("#localization-issues"), "localization-center");
    assert.equal(resolveAdminLanguageSection("#localization-approvals"), "localization-center");
    assert.equal(resolveAdminLanguageSection("#gemini-pricing"), "advanced-localization-tools");
    assert.equal(resolveAdminLanguageSection("#language-settings"), "language-settings");
  });

  it("keeps the three Languages sections mutually exclusive in the admin page source", () => {
    const section = readFileSync(path.join(here, "components/AdminLanguagesSection.tsx"), "utf8");
    assert.match(section, /role="tablist"/);
    assert.match(section, /id="localization-center"/);
    assert.match(section, /id="language-settings"/);
    assert.match(section, /id="advanced-localization-tools"/);
    assert.match(section, /hidden=\{section !== "localization-center"\}/);
    assert.match(section, /hidden=\{section !== "language-settings"\}/);
    assert.match(section, /hidden=\{section !== "advanced-localization-tools"\}/);
    assert.match(section, /section !== "advanced-localization-tools"/);
    assert.doesNotMatch(section, /Canonical Language Registry/);
  });
});
