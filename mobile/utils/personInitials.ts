/**
 * Initials for dense-list avatars. Shared by people, groups, and ledger rows.
 */
export function isYouLabel(name: string): boolean {
  return name.trim().toLowerCase() === "you";
}

export function personInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  if (trimmed.includes(" ")) {
    const parts = trimmed.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
    }
  }
  const displayName = trimmed.includes("@") ? trimmed.split("@")[0] : trimmed;
  if (displayName.length >= 2) {
    return displayName.substring(0, 2).toUpperCase();
  }
  return displayName.length > 0
    ? (displayName[0] + displayName[0]).toUpperCase()
    : "?";
}

function pushCandidate(out: string[], value: string): void {
  const glyph = value.toUpperCase();
  if (glyph.length === 2 && !out.includes(glyph)) out.push(glyph);
}

/** First+last, then first-two, then first+second-of-last, then first+third-of-first. */
export function personInitialsCandidates(name: string): string[] {
  const trimmed = name.trim();
  if (!trimmed || isYouLabel(trimmed)) return [];
  const parts = trimmed.split(/\s+/).filter(Boolean);
  const first = parts[0] ?? "";
  const last = parts.length > 1 ? parts[parts.length - 1] : "";
  const local = first.includes("@") ? first.split("@")[0] : first;
  const out: string[] = [];
  if (local && last) pushCandidate(out, `${local[0]}${last[0]}`);
  if (local.length >= 2) pushCandidate(out, `${local[0]}${local[1]}`);
  if (local && last.length >= 2) pushCandidate(out, `${local[0]}${last[1]}`);
  if (local.length >= 3) pushCandidate(out, `${local[0]}${local[2]}`);
  if (out.length === 0) {
    const fallback = personInitials(trimmed);
    if (fallback !== "?") out.push(fallback);
  }
  return out;
}

export function distinctAvatarGlyph(name: string, takenByOthers: string[]): string {
  const taken = new Set(takenByOthers.map((glyph) => glyph.toUpperCase()));
  const candidates = personInitialsCandidates(name);
  for (const candidate of candidates) {
    if (!taken.has(candidate)) return candidate;
  }
  return candidates[0] ?? "?";
}

/**
 * Glyph inside a dense avatar. Never the word You, and never YO from that label.
 * Pass profileName when `name` is the You pronoun; pass others to dodge collisions.
 */
export function avatarGlyph(
  name: string,
  options?: { profileName?: string | null; others?: string[] },
): string {
  const profile = options?.profileName?.trim() ?? "";
  const source = isYouLabel(name)
    ? (profile && !isYouLabel(profile) ? profile : "")
    : name.trim();
  // The You pronoun is not a name. Empty and You-without-profile stay "?".
  // A real name never paints "?".
  if (!source || isYouLabel(source)) return "?";
  const others = options?.others ?? [];
  const taken = others
    .filter((other) => other.trim() && !isYouLabel(other) && other.trim() !== source)
    .map((other) => personInitials(other));
  const glyph = distinctAvatarGlyph(source, taken);
  return glyph === "?" ? personInitials(source) : glyph;
}

const AVATAR_TONE_COUNT = 5;

export function avatarToneIndex(key: string): number {
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash + key.charCodeAt(i) * 17) % AVATAR_TONE_COUNT;
  }
  return hash;
}
