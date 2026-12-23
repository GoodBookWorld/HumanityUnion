import type { WebUiMessagePackRecord } from "@hu/types";

const memoryByLocaleKey = new Map<string, WebUiMessagePackRecord>();

export function resetWebUiMessagePackMemoryForTests(): void {
  memoryByLocaleKey.clear();
}

export function listWebUiMessagePackMemory(): WebUiMessagePackRecord[] {
  return [...memoryByLocaleKey.values()];
}

export function getWebUiMessagePackByLocaleMemory(
  localeKey: string,
): WebUiMessagePackRecord | null {
  return memoryByLocaleKey.get(localeKey) ?? null;
}

export function upsertWebUiMessagePackMemory(record: WebUiMessagePackRecord, localeKey: string): void {
  memoryByLocaleKey.set(localeKey, record);
}

/**
 * Compare-and-set for the in-memory adapter (parity with Mongo atomic update).
 * Returns false when a precondition fails (no write).
 */
export function compareAndSetWebUiMessagePackMemory(input: {
  readonly localeKey: string;
  readonly expectedRevision: number | null;
  readonly expectedSourceFingerprintsByPath?: Readonly<Record<string, string>> | null;
  readonly next: WebUiMessagePackRecord;
}): boolean {
  const existing = memoryByLocaleKey.get(input.localeKey) ?? null;
  if ((existing?.revision ?? null) !== input.expectedRevision) {
    return false;
  }
  const expected = input.expectedSourceFingerprintsByPath;
  const current = existing?.sourceFingerprintsByPath ?? null;
  if (expected !== undefined && expected !== current) {
    if (
      expected === null ||
      current === null ||
      Object.keys(current).length !== Object.keys(expected).length ||
      !Object.entries(expected).every(
        ([key, value]) => Object.hasOwn(current, key) && current[key] === value,
      )
    ) {
      return false;
    }
  }
  memoryByLocaleKey.set(input.localeKey, input.next);
  return true;
}
