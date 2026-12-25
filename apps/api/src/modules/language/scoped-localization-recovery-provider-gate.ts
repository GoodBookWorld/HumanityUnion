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
const admission = new AsyncLocalStorage<Admission>();

export function withScopedRecoveryAdmission<T>(guard: Admission, work: () => Promise<T>): Promise<T> {
  return admission.run(guard, work);
}

export function isScopedRecoveryDispatch(): boolean {
  return admission.getStore() !== undefined;
}

export function reserveScopedGeminiRequest(input: ScopedGeminiRequest): Promise<Receipt | null> {
  return admission.getStore()?.(input) ?? Promise.resolve(null);
}

export async function recordScopedGeminiResponse(
  receipt: Receipt | null, validHttpResponse: boolean, usage: unknown,
): Promise<void> {
  await receipt?.record(validHttpResponse, usage);
}
