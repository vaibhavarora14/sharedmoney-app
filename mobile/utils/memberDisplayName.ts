/**
 * Shared member display name for lists, rows, and avatars.
 * A member with no display name shows the part before the @ of their email,
 * never the whole address.
 */
const EMAIL_ADDRESS = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/**
 * The part of an email before the @, without a "+tag":
 * `rentalscout+tag@example.com` -> `rentalscout`. Empty when there is nothing usable.
 */
export function emailLocalPart(email?: string | null): string {
  return (email ?? "").split("@")[0].split("+")[0].trim();
}

export function personDisplayName(
  person: { full_name?: string | null; email?: string | null },
  fallback = "Someone",
): string {
  const name = (person.full_name ?? "").trim();
  // Some rows carry the address in the name field. That is not a display name.
  const nameIsEmail = EMAIL_ADDRESS.test(name);
  if (name && !nameIsEmail) return name;
  const email = (person.email ?? "").trim() || (nameIsEmail ? name : "");
  return emailLocalPart(email) || fallback;
}
