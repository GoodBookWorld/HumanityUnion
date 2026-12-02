import { formatUtcCalendarDate } from "../language/format-utc-calendar-date";

/**
 * Public Decision Session publication line.
 * The canonical timestamp stays on the projection. This returns a locale
 * calendar date, or null when the timestamp is missing or invalid.
 */
export function formatDecisionSessionPublishedDate(
  value: string | null | undefined,
  locale: string,
): string | null {
  if (typeof value !== "string" || value.trim().length === 0) {
    return null;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  try {
    return formatUtcCalendarDate(locale, date, "long");
  } catch {
    return null;
  }
}
