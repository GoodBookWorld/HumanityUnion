import { ApiRequestError } from "./api-client";

interface ParticipantErrorMessages {
  byCode?: Readonly<Record<string, string>>;
  byStatus?: Readonly<Partial<Record<number, string>>>;
}

/** Present only caller-owned, localized messages. Never display an exception's message. */
export function resolveParticipantErrorMessage(
  error: unknown,
  fallback: string,
  { byCode, byStatus }: ParticipantErrorMessages = {},
): string {
  if (!(error instanceof ApiRequestError) || error.status < 400 || error.status >= 500) {
    return fallback;
  }

  const code = error.meta?.code;
  if (typeof code === "string" && byCode && Object.hasOwn(byCode, code)) return byCode[code] ?? fallback;

  return byStatus?.[error.status] ?? fallback;
}
