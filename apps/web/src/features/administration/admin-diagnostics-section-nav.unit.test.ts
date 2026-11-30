/**
 * HU-ADMIN-DIAG-01A — in-page diagnostics navigation and knowledge table layout.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

function read(relativePath: string): string {
  return readFileSync(path.join(here, relativePath), "utf8");
}

describe("diagnostics section navigation", () => {
  it("links the five existing sections in page order with stable ids", () => {
    const diagnostics = read("components/AdminDiagnosticsSection.tsx");
    const assistant = read("components/AdminAssistantDiagnostics.tsx");
    const health = read("components/AdminSystemHealthSection.tsx");
    const polish = read("../../design-system/workspace-polish.css");
    const hrefs = [
      "#diagnostics-event-infrastructure",
      "#diagnostics-data-integrity",
      "#diagnostics-ai-assistant",
      "#diagnostics-knowledge-modules",
      "#web-memory-critical-loads",
    ];
    let cursor = diagnostics.indexOf("admin-diagnostics__section-nav");
    assert.ok(cursor > diagnostics.indexOf("Refreshing"));
    for (const href of hrefs) {
      const next = diagnostics.indexOf(`href="${href}"`, cursor);
      assert.ok(next > cursor, href);
      cursor = next;
    }
    assert.match(diagnostics, /sectionText\("eventInfrastructure"\)/);
    assert.match(diagnostics, /sectionText\("dataIntegrity"\)/);
    assert.match(diagnostics, /t\("diagnostics\.title"\)/);
    assert.match(diagnostics, /t\("diagnostics\.modules"\)/);
    assert.match(diagnostics, /sectionText\("webMemory"\)/);
    assert.match(health, /useTranslations\("adminDiagnostics"\)/);
    assert.match(health, /t\("webMemory"\)/);
    assert.doesNotMatch(diagnostics, />\s*Event Infrastructure\s*</);
    assert.doesNotMatch(diagnostics, />\s*Data Integrity\s*</);
    assert.doesNotMatch(diagnostics, />\s*Web Memory & Critical Loads\s*</);
    assert.match(diagnostics, /id="diagnostics-event-infrastructure"/);
    assert.match(diagnostics, /id="diagnostics-data-integrity"/);
    assert.match(assistant, /id="diagnostics-ai-assistant"/);
    assert.match(assistant, /id="diagnostics-knowledge-modules"/);
    assert.match(health, /id="web-memory-critical-loads"/);
    assert.match(polish, /scroll-behavior: smooth/);
    assert.match(polish, /prefers-reduced-motion: reduce/);
    assert.match(polish, /scroll-behavior: auto/);
    const styles = read("components/admin-diagnostics.css");
    assert.match(styles, /flex-wrap: wrap/);
    assert.match(styles, /scroll-margin-top: var\(--humanity-header-offset, var\(--hu-scroll-margin-top, 5rem\)\)/);
  });
});

describe("knowledge module fact tables", () => {
  it("keeps identifiers on one line and scrolls inside the table", () => {
    const styles = read("components/admin-assistant.css");
    assert.doesNotMatch(styles, /table-layout:\s*fixed/);
    assert.doesNotMatch(styles, /width:\s*32%/);
    assert.match(styles, /\.admin-assistant__facts[\s\S]*overflow-x: auto/);
    assert.match(styles, /width: max-content/);
    assert.match(styles, /white-space: nowrap/);
    assert.match(styles, /min-width: 18rem/);
    assert.match(styles, /white-space: normal/);
    assert.doesNotMatch(styles, /text-overflow:\s*ellipsis/);
  });
});
