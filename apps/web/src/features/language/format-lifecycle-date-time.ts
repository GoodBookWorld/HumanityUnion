import { formatUtcCalendarDate } from "./format-utc-calendar-date";

/**
 * Locale calendar date for public Lifecycle timestamps.
 * Time is UTC when the existing presentation includes a clock time, so the
 * reading locale controls the date and the instant stays hydration-stable.
 * Returns null when the value is missing or invalid.
 */
export function formatLifecycleDateTime(
  locale: string,
  value: string | null | undefined,
  options?: { readonly includeTime?: boolean },
): string | null {
  if (typeof value !== "string" || value.trim().length === 0) {
    return null;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  let day: string;
  try {
    day = formatUtcCalendarDate(locale, date, "long");
  } catch {
    return null;
  }
  if (!day) {
    return null;
  }
  if (options?.includeTime === false) {
    return day;
  }
  const hours = String(date.getUTCHours()).padStart(2, "0");
  const minutes = String(date.getUTCMinutes()).padStart(2, "0");
  return `${day}, ${hours}:${minutes} UTC`;
}

/** Public record timestamps keep a clock time only when the stored value has one. */
export function formatPublicRecordDate(
  locale: string,
  value: string | null | undefined,
): string | null {
  const includeTime = typeof value === "string" && value.includes("T");
  return formatLifecycleDateTime(locale, value, { includeTime });
}

/** Official Response receivedAt keeps a clock time only when the stored value has one. */
export function formatOfficialResponseReceivedAt(
  locale: string,
  value: string | null | undefined,
): string | null {
  const includeTime = typeof value === "string" && value.includes("T");
  return formatLifecycleDateTime(locale, value, { includeTime });
}
