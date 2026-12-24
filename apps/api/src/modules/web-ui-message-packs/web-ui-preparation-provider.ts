import {
  isLocalizationProviderPacingDeferredError,
  runLocalizationProviderRequest,
  waitForLocalizationProviderPacingWindow,
} from "../language/localization-provider-governor.js";
import {
  buildGeminiTranslationContents,
  GeminiTranslationProvider,
} from "../language/providers/gemini-translation-provider.js";
import { TranslationProviderError, type TranslationConfig } from "../language/translation.config.js";
import type {
  TranslationProviderRequest,
  TranslationProviderResult,
} from "../language/translation-provider.js";
import { translationReviewDigest } from "./plan-translation-review.js";
import type { WebUiPreparationCount } from "./web-ui-preparation-contract.js";

export interface WebUiPreparationProviderPolicy {
  readonly model: string;
  readonly inputTokenLimit: number;
  readonly outputTokenLimit: number;
  readonly thinkingTokenLimit: number;
  readonly priceBasis: string;
  readonly priceExpiresAt: number;
  readonly inputAccountingVersion: string;
  readonly countRequestsPerAttempt: 0 | 1;
  readonly maxAttemptCostMicros: number;
  readonly estimatedAttemptCostMicros: number | null;
  readonly costMode?: "estimated-allowance";
}

export interface WebUiPreparationProviderResponse {
  readonly result: TranslationProviderResult;
  readonly usage: {
    readonly inputTokens: number | null;
    readonly outputTokens: number | null;
    readonly thinkingTokens: number | null;
  } | null;
}

type DispatchGuard = () => Promise<void>;

export interface WebUiPreparedProviderRequest {
  readonly digest: string;
  readonly countInput?: (beforeDispatch: DispatchGuard) => Promise<WebUiPreparationCount>;
  readonly generate: (beforeDispatch: DispatchGuard) => Promise<WebUiPreparationProviderResponse>;
}

export interface WebUiPreparationProvider {
  readonly policy: WebUiPreparationProviderPolicy;
  /** Local-only. Return a one-use request plan capturing the immutable generation body. */
  prepare(request: TranslationProviderRequest): WebUiPreparedProviderRequest;
}

const INPUT_TOKEN_LIMIT = 8_000;
export const WEB_UI_PREPARATION_GEMINI_MODEL = "gemini-3.5-flash-lite";
export const WEB_UI_PREPARATION_GENERATED_TOKEN_LIMIT = 2_048;
// USD micros per million tokens; countTokens is unbilled per the billing FAQ.
const INPUT_PRICE = 300_000;
const GENERATED_PRICE = 2_500_000;
const GEMINI_POLICY = {
  model: WEB_UI_PREPARATION_GEMINI_MODEL,
  inputTokenLimit: INPUT_TOKEN_LIMIT,
  outputTokenLimit: WEB_UI_PREPARATION_GENERATED_TOKEN_LIMIT,
  thinkingTokenLimit: WEB_UI_PREPARATION_GENERATED_TOKEN_LIMIT,
  priceBasis: "Gemini Developer API standard paid text, checked 2026-12-24: USD 0.30/1M input, USD 2.50/1M generated including thinking; countTokens unbilled",
  // Internal re-verification deadline, not a Google pricing commitment.
  priceExpiresAt: Date.parse("2027-01-01T00:00:00Z"),
  countRequestsPerAttempt: 1 as const,
  maxAttemptCostMicros: Math.ceil(
    (INPUT_TOKEN_LIMIT * INPUT_PRICE + WEB_UI_PREPARATION_GENERATED_TOKEN_LIMIT * GENERATED_PRICE) / 1_000_000,
  ),
  estimatedAttemptCostMicros: null,
} as const;

/**
 * A versioned, independently verified bound on everything countTokens can omit
 * for this exact model/body, including native schema steering and server framing.
 * Not a measured average, character estimate, or fixed speculative margin.
 */
interface GeminiUncountedInputBound {
  readonly version: string;
  readonly upperBound: (input: { readonly model: string; readonly serializedBody: string }) => number | null;
}

type GeminiPreparationConfig = Pick<TranslationConfig, "provider" | "geminiModel" | "geminiApiKey">;

export async function dispatchWebUiGeminiOnce<T>(beforeDispatch: DispatchGuard, send: () => Promise<T>): Promise<T> {
  let dispatched = false;
  const admitted = () => runLocalizationProviderRequest(async () => {
    await beforeDispatch();
    dispatched = true;
    return send();
  });
  try {
    return await admitted();
  } catch (error) {
    if (dispatched || !isLocalizationProviderPacingDeferredError(error)) throw error;
    // Retry admission once, never the request. This allows sequential counts
    // and generations to coexist with the shared provider pacing window.
    await waitForLocalizationProviderPacingWindow(error.nextAllowedAt);
    return admitted();
  }
}

export function serializeWebUiGeminiRequest(
  request: TranslationProviderRequest, schema: "native" | "prompt-only",
): string {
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
  return JSON.stringify({
    model: `models/${WEB_UI_PREPARATION_GEMINI_MODEL}`,
    ...buildGeminiTranslationContents(request, "English", request.targetLanguage),
    serviceTier: "standard",
    generationConfig: {
      candidateCount: 1,
      responseMimeType: "application/json",
      ...(schema === "native" && { responseSchema: request.responseSchema }),
      maxOutputTokens: WEB_UI_PREPARATION_GENERATED_TOKEN_LIMIT,
      thinkingConfig: { thinkingLevel: "MINIMAL" },
    },
  });
}

export function createWebUiGeminiPreparationProvider(input: {
  readonly config: GeminiPreparationConfig;
  readonly uncountedInput?: GeminiUncountedInputBound;
}): WebUiPreparationProvider | null {
  const { config, uncountedInput } = input;
  if (!uncountedInput?.version.trim()) return null;
  return createCountedGeminiProvider(config, {
    inputAccountingVersion: uncountedInput.version,
  }, uncountedInput.upperBound);
}

function createCountedGeminiProvider(
  config: GeminiPreparationConfig,
  accounting: Pick<WebUiPreparationProviderPolicy, "inputAccountingVersion" | "costMode">,
  boundUncountedInput?: GeminiUncountedInputBound["upperBound"],
): WebUiPreparationProvider | null {
  const policy: WebUiPreparationProviderPolicy = Object.freeze({
    ...GEMINI_POLICY, ...accounting,
  });
  const apiKey = config.geminiApiKey?.trim();
  if (config.provider !== "gemini" || config.geminiModel !== policy.model || !apiKey) return null;
  const provider = new GeminiTranslationProvider({
    provider: "gemini",
    geminiModel: policy.model,
    geminiApiKey: apiKey,
    maxOutputTokens: policy.outputTokenLimit,
    timeoutMs: 25_000,
  });

  const estimated = policy.costMode === "estimated-allowance";
  function prepare(request: TranslationProviderRequest): WebUiPreparedProviderRequest {
    const serializedBody = serializeWebUiGeminiRequest(request, estimated ? "prompt-only" : "native");
    const uncountedTokenUpperBound = boundUncountedInput?.({ model: policy.model, serializedBody }) ?? null;
    if (!estimated && (uncountedTokenUpperBound === null ||
        !Number.isSafeInteger(uncountedTokenUpperBound) || uncountedTokenUpperBound < 0)) {
      throw new TranslationProviderError("not_configured", "WEB_UI uncounted input token bound unavailable");
    }
    if (uncountedTokenUpperBound !== null && uncountedTokenUpperBound >= policy.inputTokenLimit) {
      throw new TranslationProviderError("bad_request", "WEB_UI input token limit exceeded");
    }
    // Estimated mode checks only the counted input; null is not a bound of zero.
    const countedInputLimit = policy.inputTokenLimit - (uncountedTokenUpperBound ?? 0);
    let countedTokens: number | null = null;
    let countStarted = false;
    let generationStarted = false;
    return {
      digest: translationReviewDigest([policy.model, serializedBody]),
      async countInput(beforeDispatch) {
        if (countStarted) throw new Error("WEB_UI token count already attempted");
        countStarted = true;
        countedTokens = await dispatchWebUiGeminiOnce(beforeDispatch, () => provider.countPreparedRequest(serializedBody));
        return { countedTokens, uncountedTokenUpperBound };
      },
      async generate(beforeDispatch) {
        if (generationStarted || countedTokens === null || countedTokens > countedInputLimit) {
          throw new TranslationProviderError("bad_request", "WEB_UI generation has no eligible token count");
        }
        generationStarted = true;
        const response = await dispatchWebUiGeminiOnce(beforeDispatch, () => provider.translatePreparedRequest(serializedBody));
        const usage = response.usage;
        if (uncountedTokenUpperBound !== null && usage && (
          (usage.inputTokens !== null && usage.inputTokens > countedTokens + uncountedTokenUpperBound) ||
          (usage.outputTokens ?? 0) + (usage.thinkingTokens ?? 0) > policy.outputTokenLimit
        )) {
          throw new TranslationProviderError("malformed_response", "Gemini reported usage above the bounded policy");
        }
        return response;
      },
    };
  }
  return { policy, prepare };
}

export function getWebUiPreparationProvider(env = process.env): WebUiPreparationProvider | null {
  // Strict live mode still requires an independently verified complete-input bound.
  if (env.WEB_UI_GEMINI_PREPARATION_MODE !== "estimated-allowance") return null;
  if (env.TRANSLATION_PROVIDER !== "gemini" ||
      env.TRANSLATION_GEMINI_MODEL !== WEB_UI_PREPARATION_GEMINI_MODEL) return null;
  return createCountedGeminiProvider({
    provider: "gemini",
    geminiModel: env.TRANSLATION_GEMINI_MODEL,
    geminiApiKey: env.GEMINI_API_KEY ?? null,
  }, {
    inputAccountingVersion: "gemini-prompt-only-counted-input-v1",
    costMode: "estimated-allowance",
  });
}
