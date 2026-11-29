/**
 * HU-AI-08C.3B.6C — diagnostics UI inspects one locale and localizes the new states.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

describe("assistant diagnostics localization UI", () => {
  it("sends the inspected locale and renders the published-pack states", () => {
    const api = readFileSync(path.join(here, "assistant-admin-api.ts"), "utf8");
    const section = readFileSync(path.join(here, "components/AdminAssistantDiagnostics.tsx"), "utf8");
    assert.match(api, /locale=\$\{encodeURIComponent\(trimmed\)\}/);
    assert.match(section, /fetchAdminAssistantDiagnostics\(locale\)/);
    assert.match(section, /updateAdminAssistantOperations\(/);
    assert.match(section, /inspectedLocale/);
    assert.match(section, /dir="ltr"/);
    assert.match(section, /t\("diagnostics\.localeLabel"\)/);
    assert.match(section, /t\("diagnostics\.inspectLocale"\)/);
    assert.match(section, /t\("diagnostics\.localizationLocale"/);
    assert.match(section, /t\("diagnostics\.localizationUnavailable"/);
    assert.match(section, /t\("diagnostics\.localizationNoPublishedPack"/);
    assert.match(section, /t\("diagnostics\.localizationSourceLocale"/);
    assert.match(section, /status === "published"/);
    assert.match(section, /status === "unavailable"/);
    assert.doesNotMatch(section, /english_grounding_only/);
  });
});
