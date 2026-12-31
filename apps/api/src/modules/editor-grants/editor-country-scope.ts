import { AdministrationScopeMismatchError } from "../administration/administration.errors.js";
import { rejectUntrustedEditorCountryParameter } from "./editor-territorial-read.contracts.js";

export function rejectForgedEditorCountryParameter(input: {
  grantCountryCode: string;
  clientCountryCode?: string | null;
}): void {
  try {
    rejectUntrustedEditorCountryParameter(input);
  } catch {
    throw new AdministrationScopeMismatchError(
      "Territory is derived from the authenticated Editor grant.",
    );
  }
}

export function parseBoundedLimit(value: unknown, fallback = 25, max = 100): number {
  const parsed = typeof value === "string" ? Number.parseInt(value, 10) : Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(Math.max(Math.trunc(parsed), 1), max);
}

export function parseBoundedOffset(value: unknown): number {
  const parsed = typeof value === "string" ? Number.parseInt(value, 10) : Number(value);
  if (!Number.isFinite(parsed)) {
    return 0;
  }
  return Math.max(Math.trunc(parsed), 0);
}
