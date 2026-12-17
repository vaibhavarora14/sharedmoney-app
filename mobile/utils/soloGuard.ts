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
