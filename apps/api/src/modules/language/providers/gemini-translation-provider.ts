import { HUMANITY_UNION_TRANSLATION_TERMINOLOGY } from "../hu-terminology-glossary.js";
import { resolveLanguageRegistryLocale } from "../language-registry/language-registry.repository.js";
import { truncatedPayloadKindFromFinishReason } from "../content-translation-provider-payload.js";
import {
  isScopedRecoveryDispatch, recordScopedGeminiResponse, reserveScopedGeminiRequest,
  scopedRecoveryMaxOutputTokens,
} from "../scoped-localization-recovery-provider-gate.js";
import {
  assertGeminiTranslationConfigured,
  resolveTranslationConfig,
  TranslationProviderError,
  type TranslationConfig,
  type TranslationProviderResponseEnvelope,
} from "../translation.config.js";
import type {
  TranslationContentType,
  TranslationProvider,
  TranslationProviderRequest,
  TranslationProviderResult,
} from "../translation-provider.js";

interface GeminiGenerateContentResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string; thought?: boolean }>;
    };
    finishReason?: string;
  }>;
  promptFeedback?: {
    blockReason?: string;
  };
  error?: {
    message?: string;
    status?: string;
    code?: number;
  };
  usageMetadata?: unknown;
}

export interface GeminiTranslationUsage {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly thinkingTokens: number | null;
}

function readGeminiTranslationUsage(raw: unknown): GeminiTranslationUsage | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const usage = raw as Record<string, unknown>;
  const count = (value: unknown) =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
  return {
    inputTokens: count(usage.promptTokenCount),
    outputTokens: count(usage.candidatesTokenCount),
    thinkingTokens: count(usage.thoughtsTokenCount),
  };
}

function classifyGeminiHttpFailure(
  status: number,
  body: GeminiGenerateContentResponse,
): TranslationProviderError {
  if (status === 401 || status === 403) {
    return new TranslationProviderError("not_configured", `Gemini HTTP ${status}`);
  }
  if (status === 429) {
    return new TranslationProviderError("rate_limited", `Gemini HTTP ${status}`);
  }
  if (status >= 500) {
    return new TranslationProviderError("unavailable", `Gemini HTTP ${status}`);
  }
  const vendorMessage = body.error?.message ?? "";
  if (/API key|PERMISSION_DENIED|UNAUTHENTICATED/i.test(vendorMessage)) {
    return new TranslationProviderError("not_configured", "Gemini rejected credentials");
  }
  return new TranslationProviderError("unavailable", `Gemini HTTP ${status}`);
}

/**
 * Pack 02G Task 07C — Registry englishName when available; otherwise locale code.
 * Never fails translation setup on missing metadata.
 */
export async function resolveTranslationLanguageEnglishName(
  locale: string,
): Promise<string> {
  const trimmed = locale.trim();
  if (!trimmed) {
    return trimmed;
  }
  try {
    const record = await resolveLanguageRegistryLocale(trimmed);
    const name = record?.englishName?.trim();
    return name || trimmed;
  } catch {
    return trimmed;
  }
}

export function buildGeminiTranslationSystemInstruction(input: {
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly sourceLanguageName: string;
  readonly targetLanguageName: string;
  readonly terminologyContext?: string;
  readonly contentType?: TranslationContentType;
}): string {
  const terminology =
    input.terminologyContext?.trim() || HUMANITY_UNION_TRANSLATION_TERMINOLOGY;
  const sourceLabel = input.sourceLanguageName.trim() || input.sourceLanguage;
  const targetLabel = input.targetLanguageName.trim() || input.targetLanguage;
  const structured =
    input.contentType === "structured_json"
      ? [
          "The user message is a JSON object.",
          "Translate every human-readable translatable string value into the target language.",
          "Preserve JSON keys and structure exactly.",
          "Do not invent keys or fields.",
          "Return valid JSON only — no markdown fences.",
          // Pack 08I.5 — Blog/HTML string values inside structured JSON
          "When a JSON string value contains HTML markup (for example the blog_post `content` field): translate only participant-facing text nodes.",
          "Do not translate, rename, invent, or remove HTML tags, attributes, classes, IDs, data-* attributes, href/src URLs, or script/style/code contents.",
          "Preserve link URLs and image sources exactly.",
          "Do not wrap the entire HTML value in markdown fences.",
        ].join(" ")
      : "Return only the translated text in the target language — no preface, no markdown fences.";

  return [
    "You are a professional translator for the Humanity Union civic platform.",
    `Translate from ${sourceLabel} (${input.sourceLanguage}) into ${targetLabel} (${input.targetLanguage}).`,
    "Translate every human-readable translatable string value into the target language.",
    "Do not summarize, omit, invent, rewrite for style, or add information.",
    "Preserve paragraph structure, lists, links, URLs, numeric/statistical values, IDs, enum tokens, routes, and JSON keys.",
    // Pack 02G Task 07D — civic titles vs genuine invariants vs glossary tokens
    "Civic content titles and human-readable headings (including JSON fields such as `title`, `subject`, `question`, `overviewTitle`, and `initiativeFlowTitle`) are translatable content — translate them into the target language normally.",
    "Preserve proper names and unfamiliar terms in their original spelling when translation would be unreliable.",
    "Translate the surrounding prose.",
    "Do not invent meanings or transliterations.",
    "Do not leave an entire translatable document unchanged.",
    "Do not leave a whole title, heading, or field in the source language merely because one proper name or unfamiliar term appears inside it.",
    "Preserve genuine registered organization names, person names, established product/brand names, URLs, IDs, routes, enum tokens, acronyms, and similar invariant identifiers where appropriate; still translate surrounding prose into the target language.",
    "Do not alter voting or signature counts.",
    "Do not remove uncertainty markers.",
    "For Humanity Union canonical concepts listed below, use the preferred target-language term when those concepts appear.",
    "Keep Participant, Member, and Membership semantically distinct.",
    "Treat Humanity Union as constrained brand terminology; follow glossary guidance when provided.",
    "Glossary fallback-to-English applies only to the specific canonical terminology concept or preferred term/token when a target term is missing — never to the surrounding title, heading, sentence, or field prose.",
    "A missing target glossary term must never be interpreted as permission to leave the whole title, heading, sentence, or field in the source language.",
    "Glossary (canonical English (conceptId) => preferred target term):",
    terminology,
    structured,
  ].join("\n");
}

export function buildGeminiTranslationContents(
  request: TranslationProviderRequest,
  sourceLanguageName: string,
  targetLanguageName: string,
) {
  return {
    systemInstruction: {
      parts: [{
        text: buildGeminiTranslationSystemInstruction({
          sourceLanguage: request.sourceLanguage,
          targetLanguage: request.targetLanguage,
          sourceLanguageName,
          targetLanguageName,
          terminologyContext: request.terminologyContext,
          contentType: request.contentType,
        }),
      }],
    },
    contents: [{ role: "user", parts: [{ text: request.text }] }],
  };
}

/**
 * generateContent generationConfig for this REST client.
 * responseSchema is the OpenAPI 3.0 subset already used by civic-media PLP.
 * It is attached only when the caller supplies one, so other structured_json
 * requests keep their previous unconstrained JSON contract.
 */
export function buildGeminiGenerationConfig(input: {
  readonly maxOutputTokens: number;
  readonly responseSchema?: TranslationProviderRequest["responseSchema"];
}): {
  readonly temperature: number;
  readonly maxOutputTokens: number;
  readonly responseMimeType?: "application/json";
  readonly responseSchema?: TranslationProviderRequest["responseSchema"];
} {
  if (!input.responseSchema) {
    return {
      temperature: 0.2,
      maxOutputTokens: input.maxOutputTokens,
    };
  }
  return {
    temperature: 0.2,
    maxOutputTokens: input.maxOutputTokens,
    responseMimeType: "application/json",
    responseSchema: input.responseSchema,
  };
}

function safeGeminiResponseEnvelope(
  body: GeminiGenerateContentResponse,
  extractedText: string,
): TranslationProviderResponseEnvelope {
  const candidates = body.candidates ?? [];
  const parts = candidates[0]?.content?.parts ?? [];
  const finishReason = candidates[0]?.finishReason ?? null;
  return {
    finishReason,
    candidateCount: candidates.length,
    textPartCount: parts.filter(
      (part) => typeof part.text === "string" && part.text.length > 0,
    ).length,
    extractedLength: extractedText.length,
    failureSubtype: truncatedPayloadKindFromFinishReason(finishReason),
  };
}

/** @deprecated Pack 02F compatibility — prefer buildGeminiTranslationSystemInstruction. */
export function buildGeminiTranslationSystemInstructionForTests(
  request: TranslationProviderRequest & {
    readonly sourceLanguageName?: string;
    readonly targetLanguageName?: string;
  },
): string {
  return buildGeminiTranslationSystemInstruction({
    sourceLanguage: request.sourceLanguage,
    targetLanguage: request.targetLanguage,
    sourceLanguageName: request.sourceLanguageName ?? request.sourceLanguage,
    targetLanguageName: request.targetLanguageName ?? request.targetLanguage,
    terminologyContext: request.terminologyContext,
    contentType: request.contentType,
  });
}

/**
 * Pack 02 — first real TranslationProvider.
 * Gemini HTTP/auth details stay in this file only.
 * Never logs or returns the API key. Never silently falls back to deterministic.
 */
export class GeminiTranslationProvider implements TranslationProvider {
  readonly providerId = "gemini" as const;

  constructor(private readonly config: TranslationConfig = resolveTranslationConfig()) {}

  async translate(request: TranslationProviderRequest): Promise<TranslationProviderResult> {
    if (!request.safetyCleared) {
      throw new TranslationProviderError(
        "safety_rejected",
        "Translation refused: content was not marked safety-cleared.",
      );
    }

    assertGeminiTranslationConfigured(this.config);

    if (request.sourceLanguage === request.targetLanguage) {
      return {
        translatedText: request.text,
        providerId: this.providerId,
        isPlaceholder: false,
      };
    }

    const [sourceLanguageName, targetLanguageName] = await Promise.all([
      resolveTranslationLanguageEnglishName(request.sourceLanguage),
      resolveTranslationLanguageEnglishName(request.targetLanguage),
    ]);

    const body = JSON.stringify({
      ...buildGeminiTranslationContents(request, sourceLanguageName, targetLanguageName),
      generationConfig: {
        ...buildGeminiGenerationConfig({
          maxOutputTokens: scopedRecoveryMaxOutputTokens() ?? this.config.maxOutputTokens,
          responseSchema: request.responseSchema,
        }),
        ...(isScopedRecoveryDispatch() && { thinkingConfig: { thinkingLevel: "MINIMAL" } }),
      },
    });
    return (await this.sendGenerateContent(body, false, request)).result;
  }

  /** Caller has already validated this exact serialized, bounded generateContent request. */
  async translatePreparedRequest(body: string): Promise<{
    result: TranslationProviderResult;
    usage: GeminiTranslationUsage | null;
  }> {
    assertGeminiTranslationConfigured(this.config);
    return this.sendGenerateContent(body, true);
  }

  /** Count the immutable generation body as a GenerateContentRequest, not just its contents. */
  async countPreparedRequest(body: string): Promise<number> {
    if (isScopedRecoveryDispatch()) {
      throw new TranslationProviderError("bad_request", "Provider token counting is not part of scoped recovery.");
    }
    assertGeminiTranslationConfigured(this.config);
    const request = `{"generateContentRequest":${body}}`;
    const signal = AbortSignal.timeout(Math.min(this.config.timeoutMs, 5_000));
    const response = await this.post("countTokens", request, signal, true);
    if (!response.ok) throw classifyGeminiHttpFailure(response.status, {});
    let count: unknown;
    try {
      count = (await response.json())?.totalTokens;
    } catch {
      if (signal.aborted) throw new TranslationProviderError("timeout", "Gemini token counting timed out");
    }
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count <= 0) {
      throw new TranslationProviderError("malformed_response", "Gemini did not return a valid token count");
    }
    return count;
  }

  private async post(
    method: "generateContent" | "countTokens", body: string, signal: AbortSignal, bounded: boolean,
  ): Promise<Response> {
    const model = encodeURIComponent(this.config.geminiModel);
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:${method}`;
    try {
      return await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": this.config.geminiApiKey!,
        },
        body,
        signal,
        ...(bounded ? { redirect: "error" as const } : {}),
      });
    } catch (error) {
      if (signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        throw new TranslationProviderError("timeout", "Gemini request timed out");
      }
      throw new TranslationProviderError(
        "network_failure",
        !bounded && error instanceof Error ? error.message : "Gemini network failure",
      );
    }
  }

  private async sendGenerateContent(
    serializedBody: string, bounded: boolean,
    request?: Pick<TranslationProviderRequest, "targetLanguage" | "sourceRecordId" | "sourceVersion" | "terminologyContext">,
  ): Promise<{
    result: TranslationProviderResult;
    usage: GeminiTranslationUsage | null;
  }> {
    const receipt = await reserveScopedGeminiRequest({
      owner: "ct", model: this.config.geminiModel, body: serializedBody,
      locale: request?.targetLanguage, sourceRecordId: request?.sourceRecordId, sourceVersion: request?.sourceVersion,
      terminologyContext: request?.terminologyContext,
      timeoutMs: this.config.timeoutMs,
    });
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);

    try {
      const response = await this.post("generateContent", serializedBody, controller.signal, bounded || !!receipt);

      let body: GeminiGenerateContentResponse;
      try {
        body = (await response.json()) as GeminiGenerateContentResponse;
      } catch {
        if (bounded && controller.signal.aborted) {
          throw new TranslationProviderError("timeout", "Gemini translation timed out");
        }
        if (bounded && !response.ok) {
          throw classifyGeminiHttpFailure(response.status, {});
        }
        throw new TranslationProviderError("malformed_response", "Gemini response was not JSON");
      }

      await recordScopedGeminiResponse(receipt, response.ok && !!body && typeof body === "object", body?.usageMetadata);
      if (!response.ok) {
        throw classifyGeminiHttpFailure(response.status, body ?? {});
      }

      if (bounded && (!body || typeof body !== "object" || Array.isArray(body))) {
        throw new TranslationProviderError("malformed_response", "Gemini response was not an object");
      }

      const joined =
        body.candidates?.[0]?.content?.parts
          ?.map((part) => bounded && part.thought ? "" : part.text ?? "").join("") ?? "";
      const trimmed = joined.trim();
      const envelope = safeGeminiResponseEnvelope(body, trimmed);

      if (body.promptFeedback?.blockReason) {
        throw new TranslationProviderError(
          "safety_rejected",
          "Gemini blocked the translation request",
          undefined,
          undefined,
          { ...envelope, failureSubtype: null },
        );
      }

      if (!trimmed) {
        const kind = truncatedPayloadKindFromFinishReason(envelope.finishReason) ?? "empty_candidate";
        throw new TranslationProviderError(
          "malformed_response",
          "Gemini returned empty translation",
          kind,
          undefined,
          { ...envelope, failureSubtype: kind, extractedLength: 0 },
        );
      }

      if (bounded && (envelope.finishReason !== "STOP" || envelope.candidateCount !== 1)) {
        throw new TranslationProviderError(
          "malformed_response",
          "Gemini did not return a single complete translation",
          envelope.failureSubtype ?? undefined,
          undefined,
          envelope,
        );
      }

      const cleaned = trimmed
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/i, "")
        .trim();

      return {
        result: {
          translatedText: cleaned,
          providerId: this.providerId,
          isPlaceholder: false,
          envelope: {
            ...envelope,
            extractedLength: cleaned.length,
            failureSubtype: null,
          },
        },
        usage: bounded ? readGeminiTranslationUsage(body.usageMetadata) : null,
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}
