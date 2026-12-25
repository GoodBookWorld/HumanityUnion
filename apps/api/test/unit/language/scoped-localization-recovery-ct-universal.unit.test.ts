import assert from "node:assert/strict";
import { test } from "node:test";

import { exactScopedCtIdentity, planScopedCtRecovery } from "../../../src/modules/language/content-translation-scoped-recovery.js";
import { planContentTranslationRequests } from "../../../src/modules/language/content-translation-chunk-plan-core.js";
import { assertStructuredJsonIntegrity } from "../../../src/modules/language/content-translation-output-validation.js";
import { ContentTranslationValidationError } from "../../../src/modules/language/content-translation-failure-metadata.js";

test("scoped CT identity accepts activation kinds and rejects unresolved public news", () => {
  for (const kind of ["blog_post", "initiative", "decision_session", "collective_decision", "civic_media"] as const) {
    const identity = exactScopedCtIdentity({
      owner: "ct", kind, sourceId: kind === "civic_media" ? "civic-media-center" : `${kind}-1`,
      version: "v-abc123", locale: "de",
    }, "de");
    assert.equal(identity?.kind, kind);
  }
  assert.equal(exactScopedCtIdentity({
    owner: "ct", kind: "public_news", sourceId: "news-1", version: "v-abc123", locale: "de",
  }, "de"), null);
});

test("adaptive recovery planning can raise only the recovery ceiling and stay within 24 requests", () => {
  const previous = process.env.TRANSLATION_MAX_OUTPUT_TOKENS;
  process.env.TRANSLATION_MAX_OUTPUT_TOKENS = "4096";
  try {
    const source = {
      sourceKind: "blog_post" as const,
      fields: {
        title: "Community meeting",
        excerpt: "Residents reviewed the park plans.",
        content: `<p>${"A long paragraph with enough words to require chunks. ".repeat(80)}</p>`,
      },
    };
    const ordinary = planContentTranslationRequests(source.fields, 4096);
    const recovery = planScopedCtRecovery(source);
    assert.ok(recovery);
    assert.ok(recovery.maxOutputTokens >= 4096);
    assert.ok(recovery.maxOutputTokens <= 16_384);
    assert.ok(recovery.maxRequests >= 1 && recovery.maxRequests <= 24);
    if (ordinary.capable && ordinary.requests.length > 1) {
      assert.ok(recovery.maxRequests <= ordinary.requests.length);
    }
    assert.equal(process.env.TRANSLATION_MAX_OUTPUT_TOKENS, "4096");
  } finally {
    if (previous === undefined) delete process.env.TRANSLATION_MAX_OUTPUT_TOKENS;
    else process.env.TRANSLATION_MAX_OUTPUT_TOKENS = previous;
  }
});

test("structured JSON integrity rejects truncated or reshaped payloads", () => {
  const sourceFields = {
    structuredContent: JSON.stringify({ title: "Park decision", options: ["Yes", "No"] }),
  };
  assert.doesNotThrow(() => assertStructuredJsonIntegrity({
    sourceFields,
    translatedFields: { structuredContent: JSON.stringify({ title: "Parkentscheidung", options: ["Ja", "Nein"] }) },
  }));
  assert.throws(() => assertStructuredJsonIntegrity({
    sourceFields,
    translatedFields: { structuredContent: '{"title":"Parkentscheidung"' },
  }), ContentTranslationValidationError);
  assert.throws(() => assertStructuredJsonIntegrity({
    sourceFields,
    translatedFields: { structuredContent: JSON.stringify({ title: "Parkentscheidung" }) },
  }), ContentTranslationValidationError);
});
