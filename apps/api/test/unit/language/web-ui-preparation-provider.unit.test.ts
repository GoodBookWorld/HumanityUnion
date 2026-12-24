import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import {
  resetLanguageRegistryStoreForTests,
  setLanguageRegistryForceMemoryForTests,
} from "../../../src/modules/language/language-registry/language-registry.repository.js";
import {
  LocalizationProviderPacingDeferredError,
  setLocalizationProviderClockForTests,
  setLocalizationProviderPacingIntervalMsForTests,
} from "../../../src/modules/language/localization-provider-governor.js";
import {
  resetThinGeminiProviderStateForTests,
  setThinGeminiProviderStateForceMemoryForTests,
} from "../../../src/modules/language/media-plp-materializer/thin-gemini-provider-state.js";
import {
  buildGeminiTranslationSystemInstruction,
  GeminiTranslationProvider,
} from "../../../src/modules/language/providers/gemini-translation-provider.js";
import type { TranslationProviderRequest } from "../../../src/modules/language/translation-provider.js";
import { TranslationProviderError } from "../../../src/modules/language/translation.config.js";
import {
  webUiProviderCardinalityLines,
  webUiProviderResponseSchema,
  webUiProviderSpanInstructions,
} from "../../../src/modules/web-ui-message-packs/web-ui-message-structure-protect.js";
import {
  createWebUiGeminiPreparationProvider,
  getWebUiPreparationProvider,
} from "../../../src/modules/web-ui-message-packs/web-ui-preparation-provider.js";

const config = {
  provider: "gemini",
  geminiModel: "gemini-3.5-flash-lite",
  geminiApiKey: "test-key-not-real",
} as const;
const keys = ["home.title"];
const payload = { "home.title": ["Welcome ", "!"] };
const request = {
  sourceLanguage: "en",
  targetLanguage: "uk",
  contentType: "structured_json",
  safetyCleared: true,
  sourceRecordId: "not-sent",
  text: JSON.stringify(payload),
  terminologyContext: [
    "Fixture glossary",
    webUiProviderSpanInstructions(),
    webUiProviderCardinalityLines({ keys, payload }),
  ].join("\n"),
  responseSchema: webUiProviderResponseSchema({ keys, payload }),
} as const satisfies TranslationProviderRequest;
const translatedText = '{"home.title":["Вітаємо ","!"]}';

function response(usageMetadata?: unknown, finishReason = "STOP"): Response {
  return Response.json({
    candidates: [{ finishReason, content: { parts: [
      { thought: true, text: "not a translation" },
      { text: translatedText },
    ] } }],
    usageMetadata,
  });
}

function hasCode(code: TranslationProviderError["code"]) {
  return (error: unknown) => error instanceof TranslationProviderError && error.code === code;
}

beforeEach(() => {
  setLanguageRegistryForceMemoryForTests(true);
  resetLanguageRegistryStoreForTests();
  setThinGeminiProviderStateForceMemoryForTests(true);
  resetThinGeminiProviderStateForTests();
  setLocalizationProviderPacingIntervalMsForTests(0);
});

afterEach(() => {
  resetLanguageRegistryStoreForTests();
  setLanguageRegistryForceMemoryForTests(false);
  resetThinGeminiProviderStateForTests();
  setThinGeminiProviderStateForceMemoryForTests(false);
  setLocalizationProviderClockForTests(null);
  setLocalizationProviderPacingIntervalMsForTests(null);
});

test("live preparation is unavailable even with the approved model and a configured credential", (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected fetch"); });
  const previous = [process.env.TRANSLATION_PROVIDER, process.env.TRANSLATION_GEMINI_MODEL, process.env.GEMINI_API_KEY];
  const env = ["TRANSLATION_PROVIDER", "TRANSLATION_GEMINI_MODEL", "GEMINI_API_KEY"] as const;
  t.after(() => env.forEach((key, index) => {
    const value = previous[index];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }));
  process.env.TRANSLATION_PROVIDER = config.provider;
  process.env.TRANSLATION_GEMINI_MODEL = config.geminiModel;
  process.env.GEMINI_API_KEY = config.geminiApiKey;
  assert.equal(getWebUiPreparationProvider(), null);
  assert.equal(createWebUiGeminiPreparationProvider({ config }), null);
  assert.equal(createWebUiGeminiPreparationProvider({
    config: { ...config, geminiModel: "gemini-flash-latest" },
    boundInputTokens: () => 1,
  }), null);
  assert.equal(createWebUiGeminiPreparationProvider({
    config: { ...config, geminiApiKey: null },
    boundInputTokens: () => 1,
  }), null);
  assert.equal(fetch.mock.callCount(), 0);
});

test("local preflight checks the exact request sent once through the shared governor", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => response({
    promptTokenCount: 7_000,
    candidatesTokenCount: 50,
    thoughtsTokenCount: 0,
  }));
  setLocalizationProviderClockForTests(() => Date.parse("2026-12-24T00:00:00Z"));
  setLocalizationProviderPacingIntervalMsForTests(10_000);
  const checkedBodies: string[] = [];
  const provider = createWebUiGeminiPreparationProvider({
    config,
    boundInputTokens({ model, serializedBody }) {
      assert.equal(model, config.geminiModel);
      checkedBodies.push(serializedBody);
      return 8_000;
    },
  });
  assert.ok(provider?.validateRequest);
  provider.validateRequest(request);
  assert.equal(fetch.mock.callCount(), 0);
  const translated = await provider.translate(request);
  assert.equal(fetch.mock.callCount(), 1);
  const [url, options] = fetch.mock.calls[0]!.arguments;
  assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent");
  assert.equal(options?.method, "POST");
  assert.equal(options?.redirect, "error");
  assert.equal(new Headers(options?.headers).get("x-goog-api-key"), config.geminiApiKey);
  assert.deepEqual(checkedBodies, [options?.body, options?.body]);
  assert.deepEqual(JSON.parse(checkedBodies[0]!), {
    systemInstruction: {
      parts: [{ text: buildGeminiTranslationSystemInstruction({
        ...request,
        sourceLanguageName: "English",
        targetLanguageName: "uk",
      }) }],
    },
    contents: [{ role: "user", parts: [{ text: request.text }] }],
    serviceTier: "standard",
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema: request.responseSchema,
      maxOutputTokens: provider.policy.outputTokenLimit,
      thinkingConfig: { thinkingLevel: "MINIMAL" },
    },
  });
  assert.equal(provider.policy.inputTokenLimit, 8_000);
  assert.equal(provider.policy.outputTokenLimit, 2_048);
  assert.equal(provider.policy.thinkingTokenLimit, 2_048);
  assert.equal(provider.policy.maxAttemptCostMicros, 7_520);
  assert.equal(provider.policy.estimatedAttemptCostMicros, null);
  assert.equal(translated.result.translatedText, translatedText);
  assert.deepEqual(translated.usage, { inputTokens: 7_000, outputTokens: 50, thinkingTokens: 0 });

  await assert.rejects(() => provider.translate(request), LocalizationProviderPacingDeferredError);
  assert.equal(fetch.mock.callCount(), 1);
});

test("the caller's last local guard can stop dispatch after governor admission", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected fetch"); });
  const provider = createWebUiGeminiPreparationProvider({ config, boundInputTokens: () => 1_000 })!;
  await assert.rejects(() => provider.translate(request, () => {
    throw new Error("execution expired");
  }), /execution expired/);
  assert.equal(fetch.mock.callCount(), 0);
});

test("an absent, invalid or excessive local bound never sends, even if preflight is skipped", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected fetch"); });
  for (const [bound, code] of [
    [null, "not_configured"], [0, "not_configured"], [-1, "not_configured"],
    [NaN, "not_configured"], [Infinity, "not_configured"], [1.5, "not_configured"],
    [8_001, "bad_request"],
  ] as const) {
    const provider = createWebUiGeminiPreparationProvider({ config, boundInputTokens: () => bound });
    assert.ok(provider?.validateRequest);
    assert.throws(() => provider.validateRequest!(request), hasCode(code));
    await assert.rejects(() => provider.translate(request), hasCode(code));
  }
  const provider = createWebUiGeminiPreparationProvider({ config, boundInputTokens: () => 1_000 })!;
  await assert.rejects(() => provider.translate({ ...request, safetyCleared: false }), hasCode("safety_rejected"));
  await assert.rejects(() => provider.translate({ ...request, contentType: "plain" }), hasCode("bad_request"));
  await assert.rejects(() => provider.translate({ ...request, responseSchema: undefined }), hasCode("bad_request"));
  assert.equal(fetch.mock.callCount(), 0);
});

test("usage preserves unknown counts and refuses observed usage above the hard bounds", async (t) => {
  let nextResponse = response();
  const fetch = t.mock.method(globalThis, "fetch", async () => nextResponse);
  const provider = createWebUiGeminiPreparationProvider({ config, boundInputTokens: () => 8_000 })!;
  assert.equal((await provider.translate(request)).usage, null);

  nextResponse = response({ promptTokenCount: 0, candidatesTokenCount: "4", thoughtsTokenCount: -1 });
  assert.deepEqual((await provider.translate(request)).usage, { inputTokens: 0, outputTokens: null, thinkingTokens: null });
  nextResponse = response({ promptTokenCount: 500, candidatesTokenCount: 30 });
  assert.deepEqual((await provider.translate(request)).usage, { inputTokens: 500, outputTokens: 30, thinkingTokens: null });

  nextResponse = response({ promptTokenCount: 8_001 });
  await assert.rejects(() => provider.translate(request), hasCode("malformed_response"));
  nextResponse = response({ candidatesTokenCount: 1_048, thoughtsTokenCount: 1_001 });
  await assert.rejects(() => provider.translate(request), hasCode("malformed_response"));
  nextResponse = response({ promptTokenCount: 501 });
  const narrowerBound = createWebUiGeminiPreparationProvider({ config, boundInputTokens: () => 500 })!;
  await assert.rejects(() => narrowerBound.translate(request), hasCode("malformed_response"));
  nextResponse = response({}, "MAX_TOKENS");
  await assert.rejects(() => provider.translate(request), hasCode("malformed_response"));
  assert.equal(fetch.mock.callCount(), 7);
});

test("a failed request is not retried and arms the shared cooldown", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response("rate limit", { status: 429 }));
  const provider = createWebUiGeminiPreparationProvider({ config, boundInputTokens: () => 1_000 })!;
  await assert.rejects(() => provider.translate(request), hasCode("rate_limited"));
  await assert.rejects(() => provider.translate(request), (error: unknown) =>
    error instanceof TranslationProviderError && error.transport?.errorClass === "PROVIDER_COOLDOWN");
  assert.equal(fetch.mock.callCount(), 1);
});

test("existing Gemini translation still uses its own model and generation config", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({
    candidates: [{ content: { parts: [{ text: translatedText }] } }],
  }));
  const legacy = new GeminiTranslationProvider({
    ...config,
    geminiModel: "gemini-2.0-flash",
    timeoutMs: 1_000,
    maxOutputTokens: 256,
  });
  assert.equal((await legacy.translate(request)).translatedText, translatedText);
  assert.equal(fetch.mock.callCount(), 1);
  const [url, options] = fetch.mock.calls[0]!.arguments;
  assert.match(String(url), /\/gemini-2\.0-flash:generateContent$/);
  const wireBody = JSON.parse(String(options?.body));
  assert.equal(wireBody.serviceTier, undefined);
  assert.deepEqual(wireBody.generationConfig, {
    maxOutputTokens: 256,
    temperature: 0.2,
    responseMimeType: "application/json",
    responseSchema: request.responseSchema,
  });
});
