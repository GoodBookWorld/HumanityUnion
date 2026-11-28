import type { HumanityUnionAssistantConversationTurn } from "@hu/types";

import type { LifecycleAiConfig } from "./lifecycle-ai.config.js";
import type { LifecycleAiProviderPrompt } from "./lifecycle-ai-provider.js";

/**
 * Production Hardening Pack 01 — minimize context sent to the provider.
 * Never includes private messages, unrelated initiatives, or attachments.
 */

export function estimatePromptChars(prompt: LifecycleAiProviderPrompt): number {
  return prompt.systemPrompt.length + prompt.userPrompt.length;
}

/** Rough heuristic (~4 chars/token) for cost diagnostics only. */
export function estimatePromptTokens(prompt: LifecycleAiProviderPrompt): number {
  return Math.ceil(estimatePromptChars(prompt) / 4);
}

export function truncateText(value: string, maxChars: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  return `${trimmed.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

export function boundConversationHistory(
  history: readonly HumanityUnionAssistantConversationTurn[] | undefined,
  maxTurns: number,
  maxTurnChars: number,
): readonly HumanityUnionAssistantConversationTurn[] {
  if (!history || history.length === 0 || maxTurns <= 0) {
    return [];
  }

  return history.slice(-maxTurns).map((turn) => ({
    role: turn.role === "assistant" ? "assistant" : "participant",
    text: truncateText(typeof turn.text === "string" ? turn.text : "", maxTurnChars),
  }));
}

export function formatConversationHistoryBlock(
  history: readonly HumanityUnionAssistantConversationTurn[],
): string | null {
  if (history.length === 0) {
    return null;
  }

  const lines = history.map((turn) => {
    const label = turn.role === "assistant" ? "Assistant" : "Participant";
    return `${label}: ${turn.text}`;
  });

  return ["Recent conversation (temporary browser session only):", ...lines].join("\n");
}

const OUTPUT_FORMAT_MARKER = "\nOutput format rules:";

function keepPromptEnds(value: string, maxChars: number): string {
  const clean = value.trim();
  if (maxChars <= 0 || clean.length === 0) return "";
  if (clean.length <= maxChars) return clean;
  const marker = "\n…\n";
  if (maxChars <= marker.length + 8) return truncateText(clean, maxChars);
  const room = maxChars - marker.length;
  const headLength = Math.ceil(room * 0.62);
  const tailLength = room - headLength;
  return `${clean.slice(0, headLength).trimEnd()}${marker}${clean.slice(clean.length - tailLength).trimStart()}`;
}

export function enforcePromptBudget(
  prompt: LifecycleAiProviderPrompt,
  config: LifecycleAiConfig,
): LifecycleAiProviderPrompt {
  const maxChars = config.maxPromptChars;
  const total = estimatePromptChars(prompt);
  if (total <= maxChars) {
    return prompt;
  }

  // The stage-format catalog is the disposable tail of the system prompt.
  // Drop it before discarding the publication draft or cutting the policy head.
  const catalogAt = prompt.systemPrompt.indexOf(OUTPUT_FORMAT_MARKER);
  if (catalogAt > 0) {
    const systemWithoutCatalog = prompt.systemPrompt.slice(0, catalogAt).trimEnd();
    if (systemWithoutCatalog.length + prompt.userPrompt.length <= maxChars) {
      return { systemPrompt: systemWithoutCatalog, userPrompt: prompt.userPrompt };
    }
  }

  // A long system prompt must leave room for the draft. Short questions keep
  // nearly the whole system prompt; a long draft can use up to half the budget.
  const userBudget = Math.min(prompt.userPrompt.length, Math.floor(maxChars / 2));
  const systemBudget = Math.max(0, maxChars - userBudget);
  return {
    systemPrompt: truncateText(prompt.systemPrompt, systemBudget),
    userPrompt: keepPromptEnds(prompt.userPrompt, userBudget),
  };
}

export function logPromptSizeInDevelopment(input: {
  readonly estimatedPromptChars: number;
  readonly estimatedPromptTokens: number;
  readonly surfaceId?: string;
  readonly stageId?: string | null;
}): void {
  if (process.env.NODE_ENV !== "development" && process.env.LIFECYCLE_AI_DIAGNOSTICS !== "true") {
    return;
  }

  // Never log prompt bodies or API keys.
  console.info(
    `[lifecycle-ai] prompt_estimate chars=${input.estimatedPromptChars} tokens≈${input.estimatedPromptTokens} surface=${input.surfaceId ?? "n/a"} stage=${input.stageId ?? "n/a"}`,
  );
}
