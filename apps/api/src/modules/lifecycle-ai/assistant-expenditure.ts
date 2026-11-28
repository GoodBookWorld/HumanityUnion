/**
 * HU-AI-06B — recorded price for estimated Assistant expenditure.
 * This is not a Google invoice and it is not verified billing.
 * Output price includes thinking tokens. Search grounding is not used.
 */

export const ASSISTANT_EXPENDITURE_PRICE_VERSION =
  "gemini-3.5-flash-lite-input-0.30-output-2.50-usd-per-million";

const INPUT_NANO_USD_PER_TOKEN = 300;
const OUTPUT_NANO_USD_PER_TOKEN = 2_500;

export function nanoUsdFromReportedTokens(input: {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly thinkingTokens: number;
}): number {
  return (
    input.inputTokens * INPUT_NANO_USD_PER_TOKEN +
    (input.outputTokens + input.thinkingTokens) * OUTPUT_NANO_USD_PER_TOKEN
  );
}

/** Ceiling reserved before an external attempt. Not the later token estimate. */
export function reserveNanoUsdForAttempt(promptChars: number, maxOutputTokens: number): number {
  const inputTokens = Math.max(1, Math.ceil(Math.max(0, promptChars) / 4));
  const outputTokens = Math.max(1, maxOutputTokens);
  return inputTokens * INPUT_NANO_USD_PER_TOKEN + outputTokens * OUTPUT_NANO_USD_PER_TOKEN;
}

export function nanoUsdToUsd(nanoUsd: number): number {
  return nanoUsd / 1_000_000_000;
}

export function usdToNanoUsd(usd: number): number {
  return Math.round(usd * 1_000_000_000);
}
