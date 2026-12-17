/**
 * Solo-bill save guard (people-first redesign, decision 4, behind the
 * `solo_guard` flag). Pure logic only, so it runs under Deno tests.
 *
 * When the only person on a new bill is you, and you paid, Save becomes
 * "Add who shared it". "It's just mine" stays available as a separate,
 * secondary choice that saves the bill unsplit, as today.
 */

export const SOLO_GUARD_COPY = {
  title: "Only you are on this bill",
  body: "A split needs at least one more person. Add who shared it, or keep it as your own.",
  addPeople: "Add who shared it",
  justMine: "It's just mine. Save without splitting",
  pickerTitle: "Who shared it?",
  addSomeoneNew: "Add someone new",
} as const;

export interface SoloGuardInput {
  /** `solo_guard` remote flag. */
  flagEnabled: boolean;
  /** Editing a saved bill never shows the guard. */
  isEditing: boolean;
  /** Participant IDs the bill is split among. */
  splitParticipantIds: readonly string[];
  /** Participant IDs of everyone who paid. */
  payerParticipantIds: readonly string[];
  /** The signed-in user's participant ID in this group, if any. */
  currentParticipantId: string | null | undefined;
}

function distinct(ids: readonly string[]): string[] {
  return [...new Set(ids.filter(Boolean))];
}

function onlyMe(ids: readonly string[], me: string): boolean {
  const unique = distinct(ids);
  return unique.length === 1 && unique[0] === me;
}

/**
 * True only when the flag is on, the bill is new, the split has exactly one
 * person, that person is me, and I am the only payer.
 */
export function isSoloGuardActive(input: SoloGuardInput): boolean {
  const me = input.currentParticipantId;
  if (!input.flagEnabled || input.isEditing || !me) return false;
  return onlyMe(input.splitParticipantIds, me) && onlyMe(input.payerParticipantIds, me);
}

/**
 * Return state after "Add who shared it": people added from the guard join
 * this bill as soon as they load as active participants. Returns the next
 * split selection and the IDs still waiting to load.
 */
export function mergeLoadedSoloAdds(
  splitParticipantIds: readonly string[],
  pendingIds: readonly string[],
  activeParticipantIds: readonly string[],
): { splitParticipantIds: string[]; pendingIds: string[]; changed: boolean } {
  const active = new Set(activeParticipantIds);
  const loaded = pendingIds.filter((id) => active.has(id));
  if (loaded.length === 0) {
    return { splitParticipantIds: [...splitParticipantIds], pendingIds: [...pendingIds], changed: false };
  }
  return {
    splitParticipantIds: distinct([...splitParticipantIds, ...loaded]),
    pendingIds: pendingIds.filter((id) => !active.has(id)),
    changed: true,
  };
}

/** Share of the accent mixed into the surface for the dark-mode notice. */
export const SOLO_NOTICE_DARK_TINT = 0.18;

function hexToRgb(hex: string): [number, number, number] | null {
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return null;
  const value = parseInt(match[1], 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/** Opaque `amount` of `accent` over `surface` (both #RRGGBB). */
export function tintSurface(accent: string, surface: string, amount: number): string {
  const fg = hexToRgb(accent);
  const bg = hexToRgb(surface);
  if (!fg || !bg) return surface;
  const mix = Math.min(1, Math.max(0, amount));
  return `#${
    fg.map((channel, index) =>
      Math.round(channel * mix + bg[index] * (1 - mix)).toString(16).padStart(2, "0")
    ).join("")
  }`.toUpperCase();
}

export interface SoloNoticeThemeColors {
  primary: string;
  primaryContainer: string;
  onPrimaryContainer: string;
  surface: string;
  onSurface: string;
}

/**
 * Notice colors from existing theme tokens. Light mode keeps the soft
 * primary container. Dark mode uses a low tint of the accent on the card
 * surface, so the notice never competes with the filled primary button.
 */
export function soloNoticeColors(colors: SoloNoticeThemeColors, dark: boolean): {
  background: string;
  text: string;
  icon: string;
} {
  if (!dark) {
    return { background: colors.primaryContainer, text: colors.onPrimaryContainer, icon: colors.primary };
  }
  return {
    background: tintSurface(colors.primary, colors.surface, SOLO_NOTICE_DARK_TINT),
    text: colors.onSurface,
    icon: colors.primary,
  };
}
