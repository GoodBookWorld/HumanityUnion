import { AsyncLocalStorage } from "node:async_hooks";

export type ScopedGeminiRequest = {
  owner: "ct" | "plp";
  locale?: string;
  sourceRecordId?: string;
  sourceVersion?: string;
  terminologyContext?: string | null;
  timeoutMs: number;
  model: string;
  body: string;
};
type Receipt = { record(validHttpResponse: boolean, usage: unknown): Promise<void> };
type Admission = (input: ScopedGeminiRequest) => Promise<Receipt>;
type ScopedRecoveryAdmission = {
  readonly guard: Admission;
  readonly maxOutputTokens: number;
  readonly dispatchByMs: number | null;
};
const admission = new AsyncLocalStorage<ScopedRecoveryAdmission>();

export function withScopedRecoveryAdmission<T>(
  guard: Admission, work: () => Promise<T>, maxOutputTokens?: number, dispatchByMs?: number,
): Promise<T> {
  return admission.run({
    guard,
    maxOutputTokens: Number.isSafeInteger(maxOutputTokens) && (maxOutputTokens ?? 0) > 0
      ? maxOutputTokens as number
      : 0,
    dispatchByMs: typeof dispatchByMs === "number" && Number.isFinite(dispatchByMs) ? dispatchByMs : null,
  }, work);
}

export function isScopedRecoveryDispatch(): boolean {
  return admission.getStore() !== undefined;
}

/** Recovery-only output ceiling. Ordinary translation runtime keeps the global config. */
export function scopedRecoveryMaxOutputTokens(): number | null {
  const tokens = admission.getStore()?.maxOutputTokens;
  return typeof tokens === "number" && tokens > 0 ? tokens : null;
}

export function scopedRecoveryDispatchByMs(): number | null {
  return admission.getStore()?.dispatchByMs ?? null;
}

export function reserveScopedGeminiRequest(input: ScopedGeminiRequest): Promise<Receipt | null> {
  return admission.getStore()?.guard(input) ?? Promise.resolve(null);
}

export async function recordScopedGeminiResponse(
  receipt: Receipt | null, validHttpResponse: boolean, usage: unknown,
): Promise<void> {
  await receipt?.record(validHttpResponse, usage);
}
