import {
  buildParticipantCanonicalResolver,
  filterRedundantInvitedParticipants,
  type ParticipantForCanonical,
} from './participant-canonical.ts';

function assertEquals(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

Deno.test('canonical participants merge by user id before email, including invitation aliases', () => {
  const rows: ParticipantForCanonical[] = [
    { id: 'invite', user_id: null, email: ' OLD@example.com ', type: 'invited' },
    { id: 'former', user_id: 'user-1', email: 'old@example.com', type: 'former' },
    { id: 'member', user_id: 'user-1', email: 'new@example.com', type: 'member' },
    { id: 'duplicate', user_id: 'user-1', email: null, type: 'member' },
    { id: 'auth-invite', user_id: null, email: 'auth@example.com', type: 'invited' },
  ];
  const emails = new Map([['user-1', 'auth@example.com']]);
  const canonical = buildParticipantCanonicalResolver(rows, emails);
  assertEquals(rows.map((row) => canonical(row.id)), rows.map(() => 'member'));
  assertEquals(canonical(canonical('invite')), 'member');
  assertEquals(canonical('unknown'), 'unknown');
  assertEquals(filterRedundantInvitedParticipants(rows, emails).map((row) => row.id), [
    'former', 'member', 'duplicate',
  ]);
});

Deno.test('canonical participants merge without email but keep different linked users separate', () => {
  const rows: ParticipantForCanonical[] = [
    { id: 'first', user_id: 'user-1', email: null, type: 'member' },
    { id: 'second', user_id: 'user-1', email: '   ', type: 'member' },
    { id: 'other', user_id: 'user-2', email: 'same@example.com', type: 'member' },
    { id: 'another', user_id: 'user-3', email: 'same@example.com', type: 'member' },
    { id: 'guest-1', user_id: null, email: null, type: 'guest' },
    { id: 'guest-2', user_id: null, email: '', type: 'guest' },
  ];
  const canonical = buildParticipantCanonicalResolver(rows, new Map());
  assertEquals(rows.map((row) => canonical(row.id)), [
    'first', 'first', 'other', 'another', 'guest-1', 'guest-2',
  ]);
});

Deno.test('canonical email fallback prefers members then former participants over invitations', () => {
  const rows: ParticipantForCanonical[] = [
    { id: 'invite', user_id: null, email: ' PERSON@example.com ', type: 'invited' },
    { id: 'former', user_id: 'user-1', email: null, type: 'former' },
  ];
  const emails = new Map([['user-1', 'person@example.com']]);
  assertEquals(buildParticipantCanonicalResolver(rows, emails)('invite'), 'former');
  rows.push({ id: 'member', user_id: 'user-1', email: null, type: 'member' });
  assertEquals(buildParticipantCanonicalResolver(rows, emails)('invite'), 'member');
});
