/**
 * When a user joins after being invited, a stale `invited` participant row can remain
 * alongside their `member` row. Splits and balances key by participant_id,
 * so merge linked rows by user_id first, then unlinked rows by normalized email.
 */

export interface ParticipantForCanonical {
  id: string;
  user_id: string | null;
  email: string | null;
  type: string;
}

function normEmail(e: string): string {
  return e.toLowerCase().trim();
}

function emailForParticipant(
  p: ParticipantForCanonical,
  userIdToEmail: Map<string, string>
): string | null {
  if (p.email?.trim()) return normEmail(p.email);
  if (p.user_id) {
    const e = userIdToEmail.get(p.user_id);
    return e ? normEmail(e) : null;
  }
  return null;
}

function rankForType(type: string): number {
  if (type === 'member') return 2;
  if (type === 'former') return 1;
  return 0;
}

/**
 * Returns a function participantId -> canonical participant id (same or merged target).
 */
export function buildParticipantCanonicalResolver(
  participants: ParticipantForCanonical[],
  userIdToEmail: Map<string, string>
): (participantId: string) => string {
  const userBest = new Map<string, ParticipantForCanonical>();
  for (const p of participants) {
    if (!p.user_id) continue;
    const cur = userBest.get(p.user_id);
    if (!cur || rankForType(p.type) > rankForType(cur.type)) {
      userBest.set(p.user_id, p);
    }
  }

  const emailBest = new Map<string, ParticipantForCanonical>();

  for (const p of participants) {
    const best = (p.user_id && userBest.get(p.user_id)) || p;
    // Keep old participant addresses and the current account address as aliases.
    const aliases = [emailForParticipant(p, userIdToEmail),
      p.user_id ? userIdToEmail.get(p.user_id) : null];
    for (const alias of aliases) {
      const em = alias ? normEmail(alias) : '';
      if (!em) continue;
      const cur = emailBest.get(em);
      if (!cur || rankForType(best.type) > rankForType(cur.type) ||
        (rankForType(best.type) === rankForType(cur.type) && best.user_id && !cur.user_id)) {
        emailBest.set(em, best);
      }
    }
  }

  const remap = new Map<string, string>();
  for (const p of participants) {
    const em = emailForParticipant(p, userIdToEmail);
    // An email match must never override a known, different linked user.
    const best = p.user_id ? userBest.get(p.user_id) : em ? emailBest.get(em) : undefined;
    if (best && best.id !== p.id) {
      remap.set(p.id, best.id);
    }
  }

  return (participantId: string) => remap.get(participantId) ?? participantId;
}

/**
 * Drop invited participants that are redundant with a member/former row for the same email.
 */
export function filterRedundantInvitedParticipants<T extends ParticipantForCanonical>(
  participants: T[],
  userIdToEmail: Map<string, string>
): T[] {
  const canonical = buildParticipantCanonicalResolver(participants, userIdToEmail);
  return participants.filter((p) => {
    if (p.type !== 'invited') return true;
    return canonical(p.id) === p.id;
  });
}
