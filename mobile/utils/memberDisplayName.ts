/**
 * Shared member display name for lists, rows, and avatars.
 * A member with no display name shows the part before the @ of their email,
 * never the whole address.
 */
const EMAIL_ADDRESS = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function emailLocalPart(email: string): string {
  return email.split("@")[0].trim();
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
