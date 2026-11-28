/**
 * HU-AI-06B — per-request transport totals.
 * Held in memory for the duration of one invocation. Never persisted raw text.
 */

export interface AssistantTransportObservation {
  attempts: number;
  retries: number;
  providerDurationMs: number;
  providerDurationReports: number;
  inputTokens: number;
  inputTokenReports: number;
  outputTokens: number;
  outputTokenReports: number;
  thinkingTokens: number;
  thinkingTokenReports: number;
  usageMetadataReports: number;
}

export function createAssistantTransportObservation(): AssistantTransportObservation {
  return {
    attempts: 0,
    retries: 0,
    providerDurationMs: 0,
    providerDurationReports: 0,
    inputTokens: 0,
    inputTokenReports: 0,
    outputTokens: 0,
    outputTokenReports: 0,
    thinkingTokens: 0,
    thinkingTokenReports: 0,
    usageMetadataReports: 0,
  };
}
