const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

function validDate(dateString: string | null | undefined): Date | null {
  if (!dateString) return null;
  const date = new Date(dateString);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Day-first full date, the app's day-month style: "18 Dec 2026", in the
 * device's time zone. Built by hand so Node, browsers and devices agree.
 * Null for a missing or invalid date.
 */
export function formatDayMonthYear(dateString: string | null | undefined): string | null {
  const date = validDate(dateString);
  if (!date) return null;
  return `${date.getDate()} ${SHORT_MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

/**
 * Short day-first date for narrow rows (#741, #749): "18 Dec" in the current
 * year, "18 Dec 2025" otherwise. Null for a missing or invalid date, so a row
 * never shows "Invalid Date".
 */
export function formatShortDate(
  dateString: string | null | undefined,
  now: Date = new Date(),
): string | null {
  const date = validDate(dateString);
  if (!date) return null;
  const dayMonth = `${date.getDate()} ${SHORT_MONTHS[date.getMonth()]}`;
  return date.getFullYear() === now.getFullYear()
    ? dayMonth
    : `${dayMonth} ${date.getFullYear()}`;
}
