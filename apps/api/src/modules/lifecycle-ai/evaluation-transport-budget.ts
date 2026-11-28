/**
 * HU-AI-03C.4 — pre-request reservation for the live evaluation only.
 *
 * The reservation is separate from the Assistant's per-participant counters.
 * It counts every Gemini HTTP attempt, including a failed attempt and the one
 * allowed retry. It does not store question text, response text, or credentials.
 *
 * Standard paid pricing for gemini-3.5-flash-lite, confirmed 2026-11-27 from
 * the Gemini Developer API pricing page: $0.30 per 1M input tokens and $2.50
 * per 1M output tokens. Output price includes thinking tokens. Google Search
 * grounding is not used. Google quota is not this financial ceiling.
 */

export const EVALUATION_MODEL = "gemini-3.5-flash-lite";
export const EVALUATION_MAX_CASES = 26;
export const EVALUATION_MAX_TRANSPORT_ATTEMPTS = 40;
export const TARGETED_EVALUATION_MAX_TRANSPORT_ATTEMPTS = 32;
export const EVALUATION_MAX_USD = 2;
export const FINAL_EVALUATION_MAX_TRANSPORT_ATTEMPTS = 16;
/** Local ceiling for the eight-scenario run. The 16-attempt reservation stays under it. */
export const FINAL_EVALUATION_MAX_USD = 0.5;
export const EVALUATION_MAX_INPUT_TOKENS = 8_000;
export const EVALUATION_MAX_OUTPUT_TOKENS = 2_048;
export const EVALUATION_MAX_ATTEMPTS_PER_CASE = 2;
/** HU-AI-08B.1 — six Blog SEO cases, one transport attempt each. */
export const SEO_EVALUATION_MAX_TRANSPORT_ATTEMPTS = 6;
export const SEO_EVALUATION_MAX_ATTEMPTS_PER_CASE = 1;
export const SEO_EVALUATION_MAX_USD = 0.1;
export const EVALUATION_INPUT_USD_PER_TOKEN = 0.3 / 1_000_000;
export const EVALUATION_OUTPUT_USD_PER_TOKEN = 2.5 / 1_000_000;

const PERSONAL_OR_SECRET =
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9_-]{8,}/i;

export class EvaluationBudgetStop extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.name = "EvaluationBudgetStop";
    this.reason = reason;
  }
}

export interface EvaluationUsageSnapshot {
  readonly promptTokenCount: number | null;
  readonly candidatesTokenCount: number | null;
  readonly thoughtsTokenCount: number | null;
}

export interface EvaluationTransportLedger {
  beforeHttpAttempt(input: {
    readonly promptChars: number;
    readonly promptText: string;
    readonly apiKey: string;
  }): void;
  afterHttpAttempt(usage: EvaluationUsageSnapshot | null): void;
  maxAttemptsForRequest(): number;
  noteLiveTransport(): void;
  /**
   * Historical evaluations keep a separate reservation and do not consume the
   * shared Assistant budget. HU-AI-08B.1 sets this so the Blog authoring path
   * still reserves that shared budget inside the isolated evaluation process.
   */
  readonly reservesSharedBudget?: boolean;
  readonly stopped: boolean;
  readonly stopReason: string | null;
  readonly transportAttempts: number;
  readonly reservedUsd: number;
}

let activeLedger: EvaluationTransportLedger | null = null;

export function setEvaluationTransportLedger(ledger: EvaluationTransportLedger | null): void {
  activeLedger = ledger;
}

export function currentEvaluationLedger(): EvaluationTransportLedger | null {
  return activeLedger;
}

/**
 * Character heuristic only. It is not the Gemini tokenizer and it is not a
 * guaranteed token or financial ceiling. English often uses about four
 * characters per token, while some scripts use fewer. The evaluation refuses
 * a prompt when this heuristic exceeds 8,000, then checks reported usage
 * after a response when the provider supplies it.
 */
export function estimateEvaluationInputTokens(promptChars: number): number {
  return Math.ceil(Math.max(0, promptChars) / 3);
}

export function evaluationAttemptReservationUsd(inputTokens: number): number {
  return (
    inputTokens * EVALUATION_INPUT_USD_PER_TOKEN +
    EVALUATION_MAX_OUTPUT_TOKENS * EVALUATION_OUTPUT_USD_PER_TOKEN
  );
}

/** Largest input-token estimate whose reservation, with the output ceiling, stays within `usd`. */
export function evaluationInputTokenCeilingForUsd(usd: number): number {
  const outputUsd = EVALUATION_MAX_OUTPUT_TOKENS * EVALUATION_OUTPUT_USD_PER_TOKEN;
  const inputUsd = usd - outputUsd;
  if (inputUsd <= 0) return 0;
  return Math.floor(inputUsd / EVALUATION_INPUT_USD_PER_TOKEN);
}

/**
 * Price-sheet estimate if every allowed attempt used the full input and output
 * ceilings. It is not verified billing. 40 * (8000 * $0.30 + 2048 * $2.50) /
 * 1_000_000 = $0.3008 at the 2026-11-27 standard paid rates.
 */
export function evaluationExpenditureCeilingUsd(maxAttempts: number): number {
  return maxAttempts * evaluationAttemptReservationUsd(EVALUATION_MAX_INPUT_TOKENS);
}

export function maximumEvaluationExpenditureUsd(): number {
  return evaluationExpenditureCeilingUsd(EVALUATION_MAX_TRANSPORT_ATTEMPTS);
}

export function providerReportedExpenditureUsd(usage: EvaluationUsageSnapshot | null): number | null {
  if (!usage || usage.promptTokenCount === null) return null;
  const outputTokens = (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0);
  return (
    usage.promptTokenCount * EVALUATION_INPUT_USD_PER_TOKEN +
    outputTokens * EVALUATION_OUTPUT_USD_PER_TOKEN
  );
}

export class EvaluationRunLedger implements EvaluationTransportLedger {
  transportAttempts = 0;
  reservedUsd = 0;
  stopped = false;
  stopReason: string | null = null;
  liveTransportNoted = false;
  lastInputTokensEstimated = 0;
  lastUsage: EvaluationUsageSnapshot | null = null;
  private lastReservationUsd = 0;

  constructor(
    private readonly maxTransportAttempts = EVALUATION_MAX_TRANSPORT_ATTEMPTS,
    private readonly financialCeilingUsd = EVALUATION_MAX_USD,
    private readonly maxAttemptsPerRequest = EVALUATION_MAX_ATTEMPTS_PER_CASE,
    private readonly inputTokenCeiling = EVALUATION_MAX_INPUT_TOKENS,
    readonly reservesSharedBudget = false,
  ) {}

  maxAttemptsForRequest(): number {
    return this.maxAttemptsPerRequest;
  }

  noteLiveTransport(): void {
    this.liveTransportNoted = true;
  }

  beforeHttpAttempt(input: {
    readonly promptChars: number;
    readonly promptText: string;
    readonly apiKey: string;
  }): void {
    if (this.stopped) {
      throw new EvaluationBudgetStop(this.stopReason ?? "evaluation_stopped");
    }
    if (input.apiKey && input.promptText.includes(input.apiKey)) {
      this.stop("credential_in_payload");
    }
    if (PERSONAL_OR_SECRET.test(input.promptText)) {
      this.stop("personal_or_secret_pattern_in_payload");
    }
    const inputTokens = estimateEvaluationInputTokens(input.promptChars);
    if (inputTokens > this.inputTokenCeiling) {
      this.stop("input_token_ceiling");
    }
    const reservation = evaluationAttemptReservationUsd(inputTokens);
    if (this.transportAttempts + 1 > this.maxTransportAttempts) {
      this.stop("transport_attempt_ceiling");
    }
    if (this.reservedUsd + reservation > this.financialCeilingUsd) {
      this.stop("financial_ceiling");
    }
    this.transportAttempts += 1;
    this.reservedUsd += reservation;
    this.lastReservationUsd = reservation;
    this.lastInputTokensEstimated = inputTokens;
    this.lastUsage = null;
  }

  afterHttpAttempt(usage: EvaluationUsageSnapshot | null): void {
    this.lastUsage = usage;
    if (!usage || usage.promptTokenCount === null) {
      return;
    }
    const outputTokens =
      (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0);
    if (
      usage.promptTokenCount > this.inputTokenCeiling ||
      outputTokens > EVALUATION_MAX_OUTPUT_TOKENS
    ) {
      this.stopped = true;
      this.stopReason = "usage_exceeded_ceiling";
    }
    const actualUsd =
      usage.promptTokenCount * EVALUATION_INPUT_USD_PER_TOKEN +
      outputTokens * EVALUATION_OUTPUT_USD_PER_TOKEN;
    if (actualUsd > this.lastReservationUsd) {
      this.reservedUsd += actualUsd - this.lastReservationUsd;
      if (this.reservedUsd > this.financialCeilingUsd) {
        this.stopped = true;
        this.stopReason = "financial_ceiling";
      }
    }
  }

  private stop(reason: string): never {
    this.stopped = true;
    this.stopReason = reason;
    throw new EvaluationBudgetStop(reason);
  }
}
