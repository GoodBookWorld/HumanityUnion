import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import {
  resetLanguageRegistryStoreForTests,
  setLanguageRegistryForceMemoryForTests,
} from "../../../src/modules/language/language-registry/language-registry.repository.js";
import {
  setLocalizationProviderClockForTests,
  setLocalizationProviderPacingIntervalMsForTests,
  setLocalizationProviderSleepForTests,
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
const guard = async () => {};
const proof = (upperBound: number | null) => ({ version: "fixture-proof", upperBound: () => upperBound });

function isCount(url: unknown) {
  return String(url).endsWith(":countTokens");
}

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
  setLocalizationProviderSleepForTests(null);
});

const estimatedEnv = {
  TRANSLATION_PROVIDER: config.provider,
  TRANSLATION_GEMINI_MODEL: config.geminiModel,
  GEMINI_API_KEY: config.geminiApiKey,
  WEB_UI_GEMINI_PREPARATION_MODE: "estimated-allowance",
};
const readFixturePricing: NonNullable<Parameters<typeof getWebUiPreparationProvider>[1]> = async () => ({
  revision: "fixture-revision",
  status: "current",
  policy: {
    model: config.geminiModel, inputMicrosPerMillion: 300_000, generatedMicrosPerMillion: 2_500_000,
    sourceUrl: "https://ai.google.dev/gemini-api/docs/pricing",
    verifiedOn: "2026-12-24", verifyBy: "2099-01-01",
  },
});

test("live preparation requires the explicit estimated mode, approved model, credential and current pricing", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected fetch"); });
  const pricing = t.mock.fn(readFixturePricing);
  for (const overrides of [
    { WEB_UI_GEMINI_PREPARATION_MODE: undefined },
    { WEB_UI_GEMINI_PREPARATION_MODE: "strict" },
    { TRANSLATION_PROVIDER: undefined },
    { TRANSLATION_GEMINI_MODEL: undefined },
    { TRANSLATION_GEMINI_MODEL: "gemini-flash-latest" },
    { GEMINI_API_KEY: " " },
  ]) {
    assert.equal(await getWebUiPreparationProvider({ ...estimatedEnv, ...overrides }, pricing), null);
  }
  assert.equal(pricing.mock.callCount(), 0);
  assert.equal((await getWebUiPreparationProvider(estimatedEnv, pricing))?.policy.costMode, "estimated-allowance");
  for (const status of ["expired", "missing", "invalid"] as const) {
    assert.equal(await getWebUiPreparationProvider(estimatedEnv, async () => ({
      ...await readFixturePricing(), status,
    })), null);
  }
  assert.equal(createWebUiGeminiPreparationProvider({ config }), null);
  assert.equal(createWebUiGeminiPreparationProvider({
    config: { ...config, geminiModel: "gemini-flash-latest" },
    uncountedInput: proof(1),
  }), null);
  assert.equal(createWebUiGeminiPreparationProvider({
    config: { ...config, geminiApiKey: null },
    uncountedInput: proof(1),
  }), null);
  assert.equal(fetch.mock.callCount(), 0);
});

test("estimated mode counts the exact schema-free request once, with a threshold and combined output limit", async (t) => {
  let totalTokens = 8_000;
  const fetch = t.mock.method(globalThis, "fetch", async (url: string, _init?: RequestInit) =>
    isCount(url) ? Response.json({ totalTokens }) : response({ promptTokenCount: 8_000, candidatesTokenCount: 10 }));
  const provider = (await getWebUiPreparationProvider(estimatedEnv, readFixturePricing))!;
  const mutable = structuredClone(request) as TranslationProviderRequest & { text: string };
  const prepared = provider.prepare(mutable);
  assert.deepEqual(await prepared.countInput!(guard), { countedTokens: 8_000, uncountedTokenUpperBound: null });
  mutable.text = "not counted";
  await assert.rejects(() => prepared.countInput!(guard), /already attempted/);
  const translated = await prepared.generate(guard);
  await assert.rejects(() => prepared.generate(guard), hasCode("bad_request"));
  const [, countOptions] = fetch.mock.calls[0]!.arguments;
  const [, generateOptions] = fetch.mock.calls[1]!.arguments;
  const wireBody = JSON.parse(String(generateOptions?.body));
  assert.equal(countOptions?.body, `{"generateContentRequest":${generateOptions?.body}}`);
  assert.equal(wireBody.contents[0].parts[0].text, request.text);
  assert.equal(wireBody.systemInstruction.parts[0].text, buildGeminiTranslationSystemInstruction({
    ...request, sourceLanguageName: "English", targetLanguageName: "uk",
  }));
  assert.deepEqual(wireBody.generationConfig, {
    candidateCount: 1, responseMimeType: "application/json",
    maxOutputTokens: 2_048, thinkingConfig: { thinkingLevel: "MINIMAL" },
  });
  assert.equal(wireBody.serviceTier, "standard");
  assert.equal(translated.result.translatedText, translatedText);
  assert.deepEqual(translated.usage, { inputTokens: 8_000, outputTokens: 10, thinkingTokens: null });
  assert.equal(provider.policy.maxAttemptCostMicros, 7_520);
  totalTokens++;
  const oversized = provider.prepare(request);
  await oversized.countInput!(guard);
  await assert.rejects(() => oversized.generate(guard), hasCode("bad_request"));
  assert.equal(fetch.mock.callCount(), 3);
});

test("counting and generation go through the governor with the same full, immutable request", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) => isCount(url) ? Response.json({ totalTokens: 7_000 }) : response({
    promptTokenCount: 7_000,
    candidatesTokenCount: 50,
    thoughtsTokenCount: 0,
  }));
  let now = Date.parse("2026-12-24T00:00:00Z");
  setLocalizationProviderClockForTests(() => now);
  const wait = t.mock.fn(async (ms: number) => { now += ms; });
  setLocalizationProviderSleepForTests(wait);
  setLocalizationProviderPacingIntervalMsForTests(10_000);
  const checkedBodies: string[] = [];
  const provider = createWebUiGeminiPreparationProvider({
    config,
    uncountedInput: { version: "fixture-proof", upperBound({ model, serializedBody }) {
      assert.equal(model, config.geminiModel);
      checkedBodies.push(serializedBody);
      return 1_000;
    } },
  })!;
  const mutable = structuredClone(request) as TranslationProviderRequest & { text: string };
  const prepared = provider.prepare(mutable);
  await assert.rejects(() => prepared.generate(guard), hasCode("bad_request"));
  assert.equal(fetch.mock.callCount(), 0);
  assert.deepEqual(await prepared.countInput!(guard), { countedTokens: 7_000, uncountedTokenUpperBound: 1_000 });
  mutable.text = "not counted";
  Object.assign(mutable.responseSchema!, { description: "not counted" });
  const translated = await prepared.generate(guard);
  assert.ok(wait.mock.callCount() > 0);
  assert.equal(fetch.mock.callCount(), 2);
  const [countUrl, countOptions] = fetch.mock.calls[0]!.arguments;
  const [url, options] = fetch.mock.calls[1]!.arguments;
  assert.equal(countUrl, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:countTokens");
  assert.equal(countOptions?.redirect, "error");
  assert.equal(countOptions?.body, `{"generateContentRequest":${options?.body}}`);
  assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent");
  assert.equal(options?.method, "POST");
  assert.equal(options?.redirect, "error");
  assert.equal(new Headers(options?.headers).get("x-goog-api-key"), config.geminiApiKey);
  assert.deepEqual(checkedBodies, [options?.body]);
  assert.deepEqual(JSON.parse(checkedBodies[0]!), {
    model: `models/${config.geminiModel}`,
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
      candidateCount: 1,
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

  await assert.rejects(() => prepared.countInput!(guard), /already attempted/);
  await assert.rejects(() => prepared.generate(guard), hasCode("bad_request"));
  assert.equal(fetch.mock.callCount(), 2);
});

test("the caller's last local guard can stop dispatch after governor admission", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected fetch"); });
  const provider = createWebUiGeminiPreparationProvider({ config, uncountedInput: proof(1_000) })!;
  await assert.rejects(() => provider.prepare(request).countInput!(async () => {
    throw new Error("execution expired");
  }), /execution expired/);
  assert.equal(fetch.mock.callCount(), 0);
});

test("unavailable or excessive schema and framing proof prevents even token counting", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected fetch"); });
  for (const [bound, code] of [
    [null, "not_configured"], [-1, "not_configured"],
    [NaN, "not_configured"], [Infinity, "not_configured"], [1.5, "not_configured"],
    [8_000, "bad_request"],
  ] as const) {
    const provider = createWebUiGeminiPreparationProvider({ config, uncountedInput: proof(bound) })!;
    assert.throws(() => provider.prepare(request), hasCode(code));
  }
  const provider = createWebUiGeminiPreparationProvider({ config, uncountedInput: proof(1_000) })!;
  assert.throws(() => provider.prepare({ ...request, safetyCleared: false }), hasCode("safety_rejected"));
  assert.throws(() => provider.prepare({ ...request, contentType: "plain" }), hasCode("bad_request"));
  assert.throws(() => provider.prepare({ ...request, responseSchema: undefined }), hasCode("bad_request"));
  assert.equal(fetch.mock.callCount(), 0);
});

test("missing, malformed or oversized counts fail closed with no generation", async (t) => {
  let totalTokens: unknown = undefined;
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ totalTokens }));
  const provider = createWebUiGeminiPreparationProvider({ config, uncountedInput: proof(800) })!;
  for (const invalid of [undefined, 0, "999", -1, 0.1]) {
    totalTokens = invalid;
    const prepared = provider.prepare(request);
    await assert.rejects(() => prepared.countInput!(guard), hasCode("malformed_response"));
    await assert.rejects(() => prepared.generate(guard), hasCode("bad_request"));
  }
  totalTokens = 7_201;
  const prepared = provider.prepare(request);
  await prepared.countInput!(guard);
  await assert.rejects(() => prepared.generate(guard), hasCode("bad_request"));
  assert.equal(fetch.mock.callCount(), 6);
  assert.ok(fetch.mock.calls.every(({ arguments: [url] }) => isCount(url)));
});

test("usage preserves unknown counts and refuses observed usage above the hard bounds", async (t) => {
  let nextResponse = response();
  let totalTokens = 7_990;
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) =>
    isCount(url) ? Response.json({ totalTokens }) : nextResponse);
  const provider = createWebUiGeminiPreparationProvider({ config, uncountedInput: proof(10) })!;
  const generate = async () => {
    const prepared = provider.prepare(request);
    await prepared.countInput!(guard);
    return prepared.generate(guard);
  };
  assert.equal((await generate()).usage, null);

  nextResponse = response({ promptTokenCount: 0, candidatesTokenCount: "4", thoughtsTokenCount: -1 });
  assert.deepEqual((await generate()).usage, { inputTokens: 0, outputTokens: null, thinkingTokens: null });
  nextResponse = response({ promptTokenCount: 500, candidatesTokenCount: 30 });
  assert.deepEqual((await generate()).usage, { inputTokens: 500, outputTokens: 30, thinkingTokens: null });

  nextResponse = response({ promptTokenCount: 8_001 });
  await assert.rejects(generate, hasCode("malformed_response"));
  nextResponse = response({ candidatesTokenCount: 1_048, thoughtsTokenCount: 1_001 });
  await assert.rejects(generate, hasCode("malformed_response"));
  totalTokens = 490;
  nextResponse = response({ promptTokenCount: 501 });
  await assert.rejects(generate, hasCode("malformed_response"));
  nextResponse = response({}, "MAX_TOKENS");
  await assert.rejects(generate, hasCode("malformed_response"));
  assert.equal(fetch.mock.callCount(), 14);
});

test("a failed request is not retried and arms the shared cooldown", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response("rate limit", { status: 429 }));
  const provider = createWebUiGeminiPreparationProvider({ config, uncountedInput: proof(1_000) })!;
  await assert.rejects(() => provider.prepare(request).countInput!(guard), hasCode("rate_limited"));
  await assert.rejects(() => provider.prepare(request).countInput!(guard), (error: unknown) =>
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
