/**
 * Route restoration boundaries, grammatical compounds, and batch checkpoint timing.
 * Mock provider only.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import type { TranslationProviderId, WebUiMessageTree } from "@hu/types";

import type { TranslationProviderRequest } from "../../../src/modules/language/translation-provider.js";
import {
  assistantLocalizationSourceFingerprint,
  classifyAssistantLocalizationLeaf,
} from "../../../src/modules/web-ui-message-packs/assistant-localization-scope.js";
import {
  assertStructureMatches,
  sanitizeWebUiActivationFailureDetail,
  WebUiDraftBatchError,
} from "../../../src/modules/web-ui-message-packs/web-ui-draft-builder.js";
import {
  runWebUiMissingOnlyCatalogBuilder,
  WebUiMissingOnlyCatalogError,
} from "../../../src/modules/web-ui-message-packs/web-ui-missing-only-catalog-builder.js";
import { describeStructureMismatch } from "../../../src/modules/web-ui-message-packs/web-ui-message-pack.validate.js";
import {
  extractInternalRoutePaths,
  protectWebUiMessageForProvider,
  reconstructWebUiMessageFromProviderSpans,
  restoreWebUiMessageFromProvider,
  webUiProviderPayloadValue,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-structure-protect.js";

const ENGLISH = "Open Workspace (/workspace/authoring), then read /blog/{slug}.";
const KEY = "platformKnowledge.coverage.example.answer";

function providerResult(payload: Record<string, readonly string[]>) {
  return {
    translatedText: JSON.stringify(payload),
    providerId: "deterministic" as TranslationProviderId,
    isPlaceholder: false,
  };
}

function replaceSpans(
  request: TranslationProviderRequest,
  mapSpan: (span: string, index: number, spans: readonly string[]) => string,
) {
  const payload = JSON.parse(request.text) as Record<string, string[]>;
  return providerResult(
    Object.fromEntries(
      Object.entries(payload).map(([key, spans]) => [
        key,
        spans.map((span, index) => mapSpan(span, index, spans)),
      ]),
    ),
  );
}

describe("route detection", () => {
  it("keeps real routes, parameters, and punctuation boundaries", () => {
    assert.deepEqual(extractInternalRoutePaths("Open /blog/{slug}."), ["/blog/{slug}"]);
    assert.deepEqual(extractInternalRoutePaths("(/workspace/authoring),"), ["/workspace/authoring"]);
    assert.deepEqual(extractInternalRoutePaths("at /workspace/publishing."), ["/workspace/publishing"]);
    assert.deepEqual(extractInternalRoutePaths("Review /workspace/editorial#queue."), [
      "/workspace/editorial#queue",
    ]);
    assert.deepEqual(extractInternalRoutePaths("Use and/or carefully."), []);
    assert.deepEqual(extractInternalRoutePaths("Hello <b>there</b> and </link>."), []);
  });

  it("treats suspended hyphen compounds as prose and still sees path syntax", () => {
    assert.deepEqual(extractInternalRoutePaths("Abstimmungs-/Ergebnisprojektion"), []);
    assert.deepEqual(extractInternalRoutePaths("Entwurfs-/Veröffentlichungszyklus"), []);
    assert.deepEqual(extractInternalRoutePaths("Unterstützung-/Nicht-unterstützen"), []);
    assert.equal(
      describeStructureMismatch(
        "This stage explains the projection.",
        "Abstimmungs- und Text: Abstimmungs-/Ergebnisprojektion sowie Entwurfs-/Veröffentlichungszyklus.",
      ),
      null,
    );
    assert.deepEqual(extractInternalRoutePaths("Siehe Wort-/workspace/authoring."), [
      "/workspace/authoring",
    ]);
    assert.deepEqual(extractInternalRoutePaths("Siehe Wort-/blog/{slug}."), ["/blog/{slug}"]);
    assert.equal(
      describeStructureMismatch("No path here.", "Siehe Wort-/workspace/secret."),
      "route path differs",
    );
    assert.equal(describeStructureMismatch("Open /blog.", "ראה ב-/blog."), null);
    assert.equal(describeStructureMismatch("Open /blog.", "Siehe Wort-/registro."), "route path differs");
    assert.equal(describeStructureMismatch("Open /blog.", "Siehe /blog."), null);
  });

  it("rejects missing, modified, duplicated, and reordered routes", () => {
    const english = "Open /workspace/authoring then /workspace/publishing.";
    assert.equal(describeStructureMismatch(english, "Öffne den Arbeitsbereich."), "route path differs");
    assert.equal(
      describeStructureMismatch(english, "Öffne /workspace/authoringF then /workspace/publishing."),
      "route path differs",
    );
    assert.equal(
      describeStructureMismatch(
        english,
        "Öffne /workspace/authoring then /workspace/publishing and /workspace/authoring.",
      ),
      "route path differs",
    );
    assert.equal(
      describeStructureMismatch(english, "Öffne /workspace/publishing then /workspace/authoring."),
      "route path differs",
    );
    assert.throws(
      () => assertStructureMatches(english, "Öffne /workspace/editorial then /workspace/publishing."),
      (error: unknown) => error instanceof WebUiDraftBatchError && error.message === "route path differs",
    );
  });
});

describe("route restoration boundaries", () => {
  it("round-trips routes that already sit beside punctuation", () => {
    const protectedMessage = protectWebUiMessageForProvider(ENGLISH);
    assert.equal(protectedMessage.text.includes("/workspace/authoring"), false);
    assert.equal(protectedMessage.text.includes("/blog"), false);
    assert.equal(restoreWebUiMessageFromProvider(protectedMessage.text, ENGLISH), ENGLISH);
    assert.equal(
      reconstructWebUiMessageFromProviderSpans(ENGLISH, webUiProviderPayloadValue(ENGLISH)),
      ENGLISH,
    );
  });

  it("separates a restored route from Latin, Arabic, and Hebrew prose", () => {
    const spans = webUiProviderPayloadValue(ENGLISH);
    assert.equal(spans.length, 3);
    const latin = reconstructWebUiMessageFromProviderSpans(ENGLISH, [
      "Öffne",
      "Fähigkeiten",
      "Ende",
    ]);
    const arabic = reconstructWebUiMessageFromProviderSpans(ENGLISH, ["افتح", "ثم", "الآن"]);
    const hebrew = reconstructWebUiMessageFromProviderSpans(ENGLISH, ["פתח", "ואז", "עכשיו"]);
    for (const restored of [latin, arabic, hebrew]) {
      assert.deepEqual(extractInternalRoutePaths(restored), [
        "/workspace/authoring",
        "/blog/{slug}",
      ]);
      assert.match(restored, / \/workspace\/authoring /);
      assert.match(restored, / \/blog\/\{slug\} /);
      assert.equal(describeStructureMismatch(ENGLISH, restored), null);
    }
    assert.equal(latin, "Öffne /workspace/authoring Fähigkeiten /blog/{slug} Ende");
    assert.equal(arabic, "افتح /workspace/authoring ثم /blog/{slug} الآن");
    assert.equal(hebrew, "פתח /workspace/authoring ואז /blog/{slug} עכשיו");
  });

  it("keeps punctuation attached and the parameterized route exact", () => {
    const restored = reconstructWebUiMessageFromProviderSpans(ENGLISH, [
      "Autor (",
      "), weiter",
      ".",
    ]);
    assert.equal(restored, "Autor (/workspace/authoring), weiter /blog/{slug}.");
    assert.deepEqual(extractInternalRoutePaths(restored), [
      "/workspace/authoring",
      "/blog/{slug}",
    ]);
  });
});

describe("structure protections that stay in force", () => {
  it("still rejects placeholder, ICU, and rich-tag drift", () => {
    assert.throws(
      () => assertStructureMatches("Hello {name}.", "Hallo."),
      /Placeholders do not match English/,
    );
    assert.throws(
      () =>
        assertStructureMatches(
          "{count, plural, one {# item} other {# items}}",
          "Einträge",
        ),
      /Placeholders do not match English/,
    );
    assert.throws(
      () => assertStructureMatches("See <link>docs</link>.", "Siehe docs."),
      /Rich-text tags do not match English/,
    );
    const plural = "{count, plural, one {# item} other {# items}}";
    assert.doesNotThrow(() =>
      assertStructureMatches(plural, reconstructWebUiMessageFromProviderSpans(plural, webUiProviderPayloadValue(plural))),
    );
  });

  it("still classifies fingerprint and route drift before accepting a leaf", () => {
    const english = "Open /membership.";
    const key = "platformKnowledge.membership.apply";
    const fingerprint = assistantLocalizationSourceFingerprint(key, english);
    assert.equal(
      classifyAssistantLocalizationLeaf({
        key,
        english,
        value: "افتح /membership.",
        fingerprint,
      }),
      "existing_valid",
    );
    assert.equal(
      classifyAssistantLocalizationLeaf({
        key,
        english,
        value: "افتح /membership.",
        fingerprint: "stale",
      }),
      "stale",
    );
    assert.equal(
      classifyAssistantLocalizationLeaf({
        key,
        english,
        value: "افتح /registro.",
        fingerprint,
      }),
      "stale",
    );
    assert.match(
      sanitizeWebUiActivationFailureDetail("route path differs"),
      /structure validation rejected/,
    );
  });
});

describe("batch checkpoint timing", () => {
  const foundation: WebUiMessageTree = {
    platformKnowledge: {
      coverage: {
        example: {
          answer: ENGLISH,
        },
      },
    },
  };

  function run(outRoot: string, translator: (request: TranslationProviderRequest) => Promise<ReturnType<typeof providerResult>>) {
    return runWebUiMissingOnlyCatalogBuilder({
      locale: "eo",
      englishName: "Esperanto",
      nativeName: "Esperanto",
      textDirection: "ltr",
      publishedRevision: 1,
      existingPack: { locale: "eo", revision: 1, messages: {} },
      includePaths: [KEY],
      loadEnglishFoundation: () => foundation,
      execute: true,
      env: { TRANSLATION_PROVIDER: "gemini" },
      outRoot,
      retryDelayMs: 0,
      sleep: async () => undefined,
      log: () => undefined,
      translator,
    });
  }

  it("rejects an invalid restored route before a successful checkpoint", async () => {
    const outRoot = mkdtempSync(path.join(tmpdir(), "web-ui-route-reject-"));
    let calls = 0;
    await assert.rejects(
      () =>
        run(outRoot, async (request) => {
          calls += 1;
          return replaceSpans(request, (span, index) => (index === 0 ? "Siehe /registro (" : span));
        }),
      (error: unknown) =>
        error instanceof WebUiMissingOnlyCatalogError && error.message === "route path differs",
    );
    assert.equal(calls, 2);
    const batchDir = path.join(outRoot, "web-ui-eo-scoped", "batches");
    const batches = readdirSync(batchDir).filter((name) => name.endsWith(".json"));
    assert.equal(batches.length, 1);
    const checkpoint = JSON.parse(readFileSync(path.join(batchDir, batches[0] ?? ""), "utf8")) as {
      status: string;
      attempts: number;
    };
    assert.equal(checkpoint.status, "failed");
    assert.equal(checkpoint.attempts, 2);
    assert.equal(
      readdirSync(outRoot).some((name) => name.endsWith("missing-only-catalog.json")),
      false,
    );
    rmSync(outRoot, { recursive: true, force: true });
  });

  it("reuses an existing valid checkpoint without another provider request", async () => {
    const outRoot = mkdtempSync(path.join(tmpdir(), "web-ui-route-reuse-"));
    const first = await run(outRoot, async (request) =>
      replaceSpans(request, (_span, index, spans) => {
        if (index === 0) return "Öffne";
        if (index === spans.length - 1) return "Ende";
        return "Fähigkeiten";
      }),
    );
    assert.equal(first.providerCalls, 1);
    assert.equal(first.completedBatchCount, 1);
    const manifest = JSON.parse(
      readFileSync(path.join(outRoot, "web-ui-eo-scoped", "manifest.json"), "utf8"),
    ) as { protectionVersion: number };
    assert.equal(manifest.protectionVersion, 2);
    let resumeCalls = 0;
    const resumed = await run(outRoot, async () => {
      resumeCalls += 1;
      throw new Error("provider must not be called");
    });
    assert.equal(resumeCalls, 0);
    assert.equal(resumed.providerCalls, 0);
    assert.equal(resumed.completedBatchCount, 1);
    assert.equal(resumed.failedBatchCount, 0);
    const stored = JSON.parse(
      readFileSync(path.join(outRoot, "web-ui-eo-scoped", "translated-map.json"), "utf8"),
    ) as Record<string, string>;
    assert.equal(describeStructureMismatch(ENGLISH, stored[KEY] ?? ""), null);
    assert.deepEqual(extractInternalRoutePaths(stored[KEY] ?? ""), [
      "/workspace/authoring",
      "/blog/{slug}",
    ]);
    rmSync(outRoot, { recursive: true, force: true });
  });
});
