import { runLocalizationProviderRequest } from "../language/localization-provider-governor.js";
import {
  buildGeminiTranslationContents,
  GeminiTranslationProvider,
} from "../language/providers/gemini-translation-provider.js";
import { TranslationProviderError, type TranslationConfig } from "../language/translation.config.js";
import type {
  TranslationProviderRequest,
  TranslationProviderResult,
} from "../language/translation-provider.js";

export interface WebUiPreparationProviderPolicy {
  readonly model: string;
  readonly inputTokenLimit: number;
  readonly outputTokenLimit: number;
  readonly thinkingTokenLimit: number;
  readonly priceBasis: string;
  readonly maxAttemptCostMicros: number;
  readonly estimatedAttemptCostMicros: number | null;
}

export interface WebUiPreparationProviderResponse {
  readonly result: TranslationProviderResult;
  readonly usage: {
    readonly inputTokens: number | null;
    readonly outputTokens: number | null;
    readonly thinkingTokens: number | null;
  } | null;
}

export interface WebUiPreparationProvider {
  readonly policy: WebUiPreparationProviderPolicy;
  /** Synchronous, local-only validation that the caller can run before reserving an attempt. */
  validateRequest?(request: TranslationProviderRequest): void;
  /** Caller reserves first. The optional local guard rechecks dispatch after governor waits. */
  translate(
    request: TranslationProviderRequest,
    beforeDispatch?: () => void,
  ): Promise<WebUiPreparationProviderResponse>;
}

const INPUT_TOKEN_LIMIT = 8_000;
const GENERATED_TOKEN_LIMIT = 2_048;
const APPROVED_GEMINI_POLICY: WebUiPreparationProviderPolicy = Object.freeze({
  model: "gemini-3.5-flash-lite",
  inputTokenLimit: INPUT_TOKEN_LIMIT,
  outputTokenLimit: GENERATED_TOKEN_LIMIT,
  // maxOutputTokens bounds the sum of candidate and thought tokens. MINIMAL is
  // not zero thinking; either component could consume the entire shared limit.
  // https://discuss.ai.google.dev/t/189068
  thinkingTokenLimit: GENERATED_TOKEN_LIMIT,
  // https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite
  priceBasis: "Gemini Developer API standard paid text, verified 2026-12-24: USD 0.30/1M input, USD 2.50/1M output including thinking",
  maxAttemptCostMicros: Math.ceil((INPUT_TOKEN_LIMIT * 3 + GENERATED_TOKEN_LIMIT * 25) / 10),
  estimatedAttemptCostMicros: null,
});

/**
 * Trusted local bound for the complete input of this exact wire request and
 * model, including the system instruction, content, schema and provider framing.
 * Neither character/byte estimates nor post-response usage can implement this.
 */
type BoundGeminiInputTokens = (input: {
  readonly model: string;
  readonly serializedBody: string;
}) => number | null;

export function createWebUiGeminiPreparationProvider(input: {
  readonly config: Pick<TranslationConfig, "provider" | "geminiModel" | "geminiApiKey">;
  readonly boundInputTokens?: BoundGeminiInputTokens;
}): WebUiPreparationProvider | null {
  const { config, boundInputTokens } = input;
  const policy = APPROVED_GEMINI_POLICY;
  const apiKey = config.geminiApiKey?.trim();
  if (
    config.provider !== "gemini" || config.geminiModel !== policy.model ||
    !apiKey || !boundInputTokens
  ) {
    return null;
  }
  const provider = new GeminiTranslationProvider({
    provider: "gemini",
    geminiModel: policy.model,
    geminiApiKey: apiKey,
    maxOutputTokens: policy.outputTokenLimit,
    timeoutMs: 25_000,
  });

  const prepareRequest = (request: TranslationProviderRequest) => {
    if (request.safetyCleared !== true) {
      throw new TranslationProviderError("safety_rejected", "WEB_UI request is not safety-cleared");
    }
    if (
      request.sourceLanguage !== "en" || !request.targetLanguage.trim() ||
      request.targetLanguage.trim().toLowerCase() === "en" ||
      request.contentType !== "structured_json" || !request.text.trim() ||
      !request.responseSchema || typeof request.responseSchema !== "object" ||
      Array.isArray(request.responseSchema)
    ) {
      throw new TranslationProviderError("bad_request", "Expected a structured WEB_UI translation request");
    }
    // Use the existing prompt's locale-label fallback so preflight stays local.
    const serializedBody = JSON.stringify({
      ...buildGeminiTranslationContents(request, "English", request.targetLanguage),
      serviceTier: "standard",
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: request.responseSchema,
        maxOutputTokens: policy.outputTokenLimit,
        thinkingConfig: { thinkingLevel: "MINIMAL" },
      },
    });
    // No tools, caching, batching, sampling overrides or multi-candidate generation.
    // The string checked here is the same immutable string passed to fetch.
    const tokenBound = boundInputTokens({ model: policy.model, serializedBody });
    if (tokenBound === null || !Number.isSafeInteger(tokenBound) || tokenBound <= 0) {
      throw new TranslationProviderError("not_configured", "WEB_UI input token bound unavailable");
    }
    if (tokenBound > policy.inputTokenLimit) {
      throw new TranslationProviderError("bad_request", "WEB_UI input token limit exceeded");
    }
    return { serializedBody, tokenBound };
  };

  return {
    policy,
    validateRequest(request) {
      prepareRequest(request);
    },
    async translate(request, beforeDispatch) {
      const { serializedBody, tokenBound } = prepareRequest(request);
      const response = await runLocalizationProviderRequest(() => {
        beforeDispatch?.();
        return provider.translatePreparedRequest(serializedBody);
      });
      const usage = response.usage;
      if (usage && (
        (usage.inputTokens !== null && usage.inputTokens > tokenBound) ||
        (usage.outputTokens ?? 0) + (usage.thinkingTokens ?? 0) > GENERATED_TOKEN_LIMIT
      )) {
        throw new TranslationProviderError("malformed_response", "Gemini reported usage above the bounded policy");
      }
      return response;
    },
  };
}

export function getWebUiPreparationProvider(): WebUiPreparationProvider | null {
  // No vetted local tokenizer or full-input bound for this model/request is wired.
  // generateContent has no per-request input cap and countTokens would be a
  // second outbound request. Credentials and model configuration cannot enable it.
  return null;
}
