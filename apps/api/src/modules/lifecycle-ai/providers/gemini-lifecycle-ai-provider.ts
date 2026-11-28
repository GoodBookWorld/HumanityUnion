import type { InitiativeLifecycleAiAssistSuggestion } from "@hu/types";

import { parseSectionedSuggestions } from "../build-lifecycle-ai-prompt.js";
import { readIntelligencePolicyAvailability } from "../intelligence-policy.js";
import { currentEvaluationLedger } from "../evaluation-transport-budget.js";
import { geminiExternalAssistanceResponseSchema } from "../external-assistance-response-contract.js";
import {
  assertGeminiLifecycleAiConfigured,
  resolveLifecycleAiConfig,
  type LifecycleAiConfig,
} from "../lifecycle-ai.config.js";
import { LifecycleAiError } from "../lifecycle-ai.errors.js";
import type { LifecycleAiProvider, LifecycleAiProviderRequest } from "../lifecycle-ai-provider.js";
import { reserveAssistantExternalAttempt } from "../assistant-operational-store.js";

interface GeminiGenerateContentResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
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
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    totalTokenCount?: number;
  };
}

export function buildGeminiGenerateContentBody(input: {
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly maxOutputTokens: number;
  readonly evaluationBound: boolean;
  readonly structuredOutput: boolean;
}): {
  readonly systemInstruction: { readonly parts: ReadonlyArray<{ readonly text: string }> };
  readonly contents: ReadonlyArray<{
    readonly role: "user";
    readonly parts: ReadonlyArray<{ readonly text: string }>;
  }>;
  readonly generationConfig: {
    readonly temperature: number;
    readonly maxOutputTokens: number;
    readonly thinkingConfig?: { readonly thinkingLevel: "MINIMAL" };
    readonly responseMimeType?: "application/json";
    readonly responseSchema?: ReturnType<typeof geminiExternalAssistanceResponseSchema>;
  };
} {
  return {
    systemInstruction: { parts: [{ text: input.systemPrompt }] },
    contents: [{ role: "user", parts: [{ text: input.userPrompt }] }],
    generationConfig: {
      temperature: 0.3,
      maxOutputTokens: input.maxOutputTokens,
      ...(input.evaluationBound ? { thinkingConfig: { thinkingLevel: "MINIMAL" as const } } : {}),
      ...(input.structuredOutput
        ? {
            responseMimeType: "application/json" as const,
            responseSchema: geminiExternalAssistanceResponseSchema(),
          }
        : {}),
    },
  };
}

export interface GeminiAssistExecutionResult {
  readonly suggestions: readonly InitiativeLifecycleAiAssistSuggestion[];
  readonly isPlaceholder: boolean;
  readonly retryCount: number;
}

function classifyGeminiHttpFailure(status: number, body: GeminiGenerateContentResponse): LifecycleAiError {
  if (status === 401 || status === 403) {
    return new LifecycleAiError("not_configured", `Gemini HTTP ${status}`);
  }

  if (status === 429) {
    return new LifecycleAiError("rate_limited", `Gemini HTTP ${status}`);
  }

  if (status >= 500) {
    return new LifecycleAiError("unavailable", `Gemini HTTP ${status}`);
  }

  const vendorMessage = body.error?.message ?? "";
  if (/API key|PERMISSION_DENIED|UNAUTHENTICATED/i.test(vendorMessage)) {
    return new LifecycleAiError("not_configured", "Gemini rejected credentials");
  }

  return new LifecycleAiError("unavailable", `Gemini HTTP ${status}`);
}

function isRetryableError(error: unknown): boolean {
  if (!(error instanceof LifecycleAiError)) {
    return false;
  }
  return (
    error.code === "timeout" ||
    error.code === "network_failure" ||
    error.code === "unavailable" ||
    error.code === "rate_limited"
  );
}

function noteTransportDuration(request: LifecycleAiProviderRequest, startedAt: number): void {
  const observation = request.transportObservation;
  if (!observation || currentEvaluationLedger()) return;
  observation.providerDurationMs += Math.max(0, Date.now() - startedAt);
  observation.providerDurationReports += 1;
}

function noteTransportUsage(
  request: LifecycleAiProviderRequest,
  usage: GeminiGenerateContentResponse["usageMetadata"],
): void {
  const observation = request.transportObservation;
  if (!observation || !usage || currentEvaluationLedger()) return;
  let reported = false;
  if (typeof usage.promptTokenCount === "number") {
    observation.inputTokens += usage.promptTokenCount;
    observation.inputTokenReports += 1;
    reported = true;
  }
  if (typeof usage.candidatesTokenCount === "number") {
    observation.outputTokens += usage.candidatesTokenCount;
    observation.outputTokenReports += 1;
    reported = true;
  }
  if (typeof usage.thoughtsTokenCount === "number") {
    observation.thinkingTokens += usage.thoughtsTokenCount;
    observation.thinkingTokenReports += 1;
    reported = true;
  }
  if (reported) observation.usageMetadataReports += 1;
}

function noteTransportRetry(request: LifecycleAiProviderRequest): void {
  if (!request.transportObservation || currentEvaluationLedger()) return;
  request.transportObservation.retries += 1;
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new LifecycleAiError("timeout", "Gemini request cancelled"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new LifecycleAiError("timeout", "Gemini request cancelled"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * First real Lifecycle AI provider. Gemini HTTP/auth details stay in this file only.
 * Never logs or returns the API key. Never silently falls back to deterministic.
 * Production Hardening Pack 01: timeout + max two retries + cancellation support.
 */
export class GeminiLifecycleAiProvider implements LifecycleAiProvider {
  readonly providerId = "gemini" as const;

  constructor(private readonly config: LifecycleAiConfig = resolveLifecycleAiConfig()) {}

  async assist(request: LifecycleAiProviderRequest): Promise<{
    readonly suggestions: readonly InitiativeLifecycleAiAssistSuggestion[];
    readonly isPlaceholder: boolean;
  }> {
    const result = await this.assistWithRetries(request);
    return {
      suggestions: result.suggestions,
      isPlaceholder: result.isPlaceholder,
    };
  }

  async assistWithRetries(
    request: LifecycleAiProviderRequest,
    externalSignal?: AbortSignal,
  ): Promise<GeminiAssistExecutionResult> {
    assertGeminiLifecycleAiConfigured(this.config);

    const configuredRetries = Number.isFinite(this.config.maxRetries)
      ? Math.max(0, Math.min(2, this.config.maxRetries))
      : 2;
    const evaluationAttempts = currentEvaluationLedger()?.maxAttemptsForRequest() ?? null;
    const maxAttempts = evaluationAttempts ?? 1 + configuredRetries;
    let lastError: unknown;
    let retryCount = 0;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (externalSignal?.aborted) {
        throw new LifecycleAiError("timeout", "Gemini request cancelled");
      }

      try {
        const suggestions = await this.executeOnce(request, externalSignal);
        return { suggestions, isPlaceholder: false, retryCount };
      } catch (error) {
        lastError = error;
        const canRetry = attempt < maxAttempts && isRetryableError(error);
        if (!canRetry) {
          throw error;
        }
        noteTransportRetry(request);
        retryCount += 1;
        await sleep(250 * attempt, externalSignal);
      }
    }

    if (lastError instanceof LifecycleAiError) {
      throw lastError;
    }
    throw new LifecycleAiError("unavailable", "Gemini retries exhausted");
  }

  private async requestGeneratedText(
    request: LifecycleAiProviderRequest,
    externalSignal?: AbortSignal,
  ): Promise<string> {
    if (!readIntelligencePolicyAvailability().available) {
      throw new LifecycleAiError(
        "not_configured",
        "Humanity Union Intelligence Policy must load before an external request.",
      );
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);
    const onExternalAbort = () => controller.abort();
    externalSignal?.addEventListener("abort", onExternalAbort);

    try {
      const model = encodeURIComponent(request.model?.trim() || this.config.geminiModel);
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
      const ledger = currentEvaluationLedger();
      const systemPrompt = request.prompt.systemPrompt;
      const userPrompt = request.prompt.userPrompt;
      const evaluationBound = ledger !== null;
      const maxOutputTokens = evaluationBound
        ? Math.min(this.config.maxOutputTokens, 2048)
        : this.config.maxOutputTokens;
      ledger?.beforeHttpAttempt({
        promptChars: systemPrompt.length + userPrompt.length,
        promptText: `${systemPrompt}\n${userPrompt}`,
        apiKey: this.config.geminiApiKey ?? "",
      });
      const requestBody = buildGeminiGenerateContentBody({
        systemPrompt,
        userPrompt,
        maxOutputTokens,
        evaluationBound,
        structuredOutput: request.presentationMode === "external_assistance",
      });

      if (!ledger || ledger.reservesSharedBudget === true) {
        const reservation = await reserveAssistantExternalAttempt({
          subject: request.externalBudgetSubject ?? "",
          promptChars: systemPrompt.length + userPrompt.length,
          maxOutputTokens,
        });
        if (reservation === "unavailable") {
          throw new LifecycleAiError(
            "budget_unavailable",
            "Shared Assistant budget enforcement is unavailable.",
          );
        }
        if (reservation === "denied") {
          throw new LifecycleAiError("budget_exceeded", "Shared Assistant external budget is exhausted.");
        }
        if (request.transportObservation) request.transportObservation.attempts += 1;
      }

      let response: Response;
      const transportStartedAt = Date.now();
      try {
        ledger?.noteLiveTransport();
        response = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": this.config.geminiApiKey!,
          },
          body: JSON.stringify(requestBody),
          signal: controller.signal,
        });
      } catch (error) {
        noteTransportDuration(request, transportStartedAt);
        if (error instanceof Error && error.name === "AbortError") {
          throw new LifecycleAiError("timeout", "Gemini request aborted by timeout");
        }

        throw new LifecycleAiError(
          "network_failure",
          error instanceof Error ? error.message : "Gemini network failure",
        );
      }
      noteTransportDuration(request, transportStartedAt);

      let body: GeminiGenerateContentResponse;
      try {
        body = (await response.json()) as GeminiGenerateContentResponse;
      } catch {
        throw new LifecycleAiError("malformed_response", "Gemini response was not JSON");
      }
      noteTransportUsage(request, body.usageMetadata);

      if (!response.ok) {
        throw classifyGeminiHttpFailure(response.status, body);
      }

      if (body.promptFeedback?.blockReason) {
        throw new LifecycleAiError(
          "safety_refusal",
          `Gemini promptFeedback.blockReason=${body.promptFeedback.blockReason}`,
        );
      }

      const finishReason = body.candidates?.[0]?.finishReason;
      if (finishReason && /SAFETY|BLOCK|RECITATION|PROHIBITED/i.test(finishReason)) {
        throw new LifecycleAiError("safety_refusal", `Gemini finishReason=${finishReason}`);
      }

      const content = body.candidates?.[0]?.content?.parts
        ?.map((part) => part.text ?? "")
        .join("")
        .trim();

      if (!content) {
        throw new LifecycleAiError("malformed_response", "Gemini returned empty content");
      }

      ledger?.afterHttpAttempt(
        body.usageMetadata
          ? {
              promptTokenCount: body.usageMetadata.promptTokenCount ?? null,
              candidatesTokenCount: body.usageMetadata.candidatesTokenCount ?? null,
              thoughtsTokenCount: body.usageMetadata.thoughtsTokenCount ?? null,
            }
          : null,
      );
      return content;
    } finally {
      clearTimeout(timeout);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    }
  }

  /**
   * Raw model text for supplementary assistance. The caller validates it before
   * any user-visible return. This does not parse authoring sections.
   */
  async completeText(
    request: LifecycleAiProviderRequest,
    externalSignal?: AbortSignal,
  ): Promise<string> {
    if (!this.config.geminiApiKey?.trim()) {
      throw new LifecycleAiError("not_configured", "GEMINI_API_KEY is missing");
    }
    const configuredRetries = Number.isFinite(this.config.maxRetries)
      ? Math.max(0, Math.min(2, this.config.maxRetries))
      : 2;
    const evaluationAttempts = currentEvaluationLedger()?.maxAttemptsForRequest() ?? null;
    const maxAttempts = evaluationAttempts ?? 1 + configuredRetries;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await this.requestGeneratedText(request, externalSignal);
      } catch (error) {
        lastError = error;
        const canRetry = attempt < maxAttempts && isRetryableError(error);
        if (!canRetry) {
          throw error;
        }
        noteTransportRetry(request);
        await sleep(250 * attempt, externalSignal);
      }
    }

    if (lastError instanceof LifecycleAiError) {
      throw lastError;
    }
    throw new LifecycleAiError("unavailable", "Gemini retries exhausted");
  }

  private async executeOnce(
    request: LifecycleAiProviderRequest,
    externalSignal?: AbortSignal,
  ): Promise<readonly InitiativeLifecycleAiAssistSuggestion[]> {
    const content = await this.requestGeneratedText(request, externalSignal);
    return parseSectionedSuggestions(
      content,
      request.operation,
      request.stageId,
      `Gemini suggestion for ${request.stageLabel} (${request.operation}). Review and edit before Save.`,
    );
  }
}
