/**
 * Formats a date string to a user-friendly format
 */
export function formatDate(dateString: string): string {
  const date = new Date(dateString);
  return date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/**
 * Short form of {@link formatDate} for narrow rows (#741): "Dec 18" in the
 * current year, "Dec 18, 2025" otherwise. Null for a missing or invalid date,
 * so a row never shows "Invalid Date".
 */
export function formatShortDate(
  dateString: string | null | undefined,
  now: Date = new Date(),
): string | null {
  if (!dateString) return null;
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return null;
  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  }
  return formatDate(dateString);
}
