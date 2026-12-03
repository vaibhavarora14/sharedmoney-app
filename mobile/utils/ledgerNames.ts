import type { Participant } from "../types";
import {
  resolveParticipantNameString,
  type PersonNameSource,
} from "./memberDisplayName";

export interface LedgerNameMember {
  participant_id?: string | null;
  id?: string | null;
  user_id?: string | null;
  full_name?: string | null;
  email?: string | null;
  status?: string | null;
  type?: string | null;
}

export function resolveLedgerParticipantName(input: {
  participantId?: string | null;
  userId?: string | null;
  currentUserId?: string | null;
  currentParticipantId?: string | null;
  row?: PersonNameSource | null;
  participants?: Participant[] | null;
  members?: LedgerNameMember[] | null;
}): string {
  return resolveParticipantNameString({
    participantId: input.participantId,
    userId: input.userId,
    currentUserId: input.currentUserId,
    currentParticipantId: input.currentParticipantId,
    row: input.row,
    participants: input.participants,
    members: input.members,
  });
}
