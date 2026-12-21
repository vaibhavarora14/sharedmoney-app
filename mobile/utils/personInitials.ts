import { emailLocalPart } from "./memberDisplayName";

/**
 * Initials for dense-list avatars. Shared by people, groups, and ledger rows.
 */
export function isYouLabel(name: string): boolean {
  return name.trim().toLowerCase() === "you";
}

/**
 * First-name initial plus surname initial of this person's own name. A single
 * name (or an email's local part) gives its first two letters. Initials never
 * change to dodge another person's.
 */
export function personInitials(name: string): string {
  const trimmed = name.replace(/\s*\(Former\)\s*$/i, "").trim();
  if (!trimmed) return "?";
  if (trimmed.includes(" ")) {
    const parts = trimmed.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
    }
  }
  const displayName = trimmed.includes("@") ? emailLocalPart(trimmed) : trimmed;
  if (displayName.length >= 2) {
    return displayName.substring(0, 2).toUpperCase();
  }
  return displayName.length > 0
    ? (displayName[0] + displayName[0]).toUpperCase()
    : "?";
}

/**
 * Glyph inside an avatar. Never the word You, and never YO from that label.
 * Pass profileName when `name` is the You pronoun.
 */
export function avatarGlyph(
  name: string,
  options?: { profileName?: string | null },
): string {
  const profile = options?.profileName?.trim() ?? "";
  const source = isYouLabel(name) ? profile : name.trim();
  // The You pronoun is not a name. Empty and You-without-profile stay "?".
  if (!source || isYouLabel(source)) return "?";
  return personInitials(source);
}

const AVATAR_TONE_COUNT = 5;

export function avatarToneIndex(key: string): number {
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash + key.charCodeAt(i) * 17) % AVATAR_TONE_COUNT;
  }
  return hash;
}
