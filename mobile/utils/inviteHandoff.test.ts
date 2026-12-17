import { assertEquals } from "jsr:@std/assert@1";
import { createInviteHandoff, inviteFailure, inviteTokenFromReferrer, PENDING_INVITE_TOKEN_KEY } from "./inviteHandoff.ts";

const TOKEN = "ab".repeat(32);
const SECOND = "cd".repeat(32);
function setup() {
  const data = new Map<string, string>();
  const storage = {
    getItem: async (key: string) => data.get(key) ?? null,
    setItem: async (key: string, value: string) => { data.set(key, value); },
    removeItem: async (key: string) => { data.delete(key); },
  };
  return { data, storage, handoff: createInviteHandoff(storage) };
}
function consumer(overrides = {}) {
  const opened: string[] = [];
  const failures: unknown[] = [];
  const joined: string[] = [];
  return {
    opened, failures, joined,
    ready: true, isGuest: false, isCurrent: () => true,
    redeem: async (_token: string) => ({ status: "joined" as const, group_id: "group-1" }),
    openGroup: async (id: string) => { opened.push(id); },
    onJoined: (status: string) => { joined.push(status); },
    onFailure: (failure: unknown) => { failures.push(failure); },
    requestSignIn: () => {},
    ...overrides,
  };
}

for (const method of ["Google", "Apple", "email", "guest upgrade"]) {
  Deno.test(`pending invite survives restart and ${method} auth, then opens the joined group`, async () => {
    const { storage, handoff, data } = setup();
    await handoff.save(TOKEN);
    const before = consumer({ ready: false });
    await handoff.consume(before);
    assertEquals(before.opened, []);
    assertEquals(data.get(PENDING_INVITE_TOKEN_KEY), TOKEN);
    const after = consumer();
    await createInviteHandoff(storage).consume(after);
    assertEquals(after.opened, ["group-1"]);
    assertEquals(data.has(PENDING_INVITE_TOKEN_KEY), false);
  });
}
Deno.test("guest sign-in prompt retains token for an upgrade with the same user id", async () => {
  const { handoff, data } = setup();
  await handoff.save(TOKEN);
  let prompted = false;
  await handoff.consume(consumer({ isGuest: true, requestSignIn: () => { prompted = true; } }));
  assertEquals(prompted, true);
  assertEquals(data.get(PENDING_INVITE_TOKEN_KEY), TOKEN);
  const after = consumer();
  await handoff.consume(after);
  assertEquals(after.opened, ["group-1"]);
});
Deno.test("Play referrer is validated, recovered once and never replaces a newer invite", async () => {
  assertEquals(inviteTokenFromReferrer(`invite_token=${TOKEN}`), TOKEN);
  assertEquals(inviteTokenFromReferrer("utm_source=organic"), null);
  assertEquals(inviteTokenFromReferrer("invite_token=bad"), null);
  const { handoff, storage, data } = setup();
  await handoff.restoreInstallReferrer(async () => `invite_token=${TOKEN}`);
  assertEquals(data.get(PENDING_INVITE_TOKEN_KEY), TOKEN);
  await handoff.consume(consumer());
  await createInviteHandoff(storage).restoreInstallReferrer(async () => `invite_token=${TOKEN}`);
  assertEquals(data.has(PENDING_INVITE_TOKEN_KEY), false);
  const other = setup();
  await other.handoff.save(SECOND);
  await other.handoff.restoreInstallReferrer(async () => `invite_token=${TOKEN}`);
  assertEquals(other.data.get(PENDING_INVITE_TOKEN_KEY), SECOND);
});
Deno.test("unavailable Play service can retry next launch without losing pending invite", async () => {
  const { handoff, storage, data } = setup();
  await handoff.restoreInstallReferrer(async () => { throw new Error("unavailable"); });
  await createInviteHandoff(storage).restoreInstallReferrer(async () => `invite_token=${TOKEN}`);
  assertEquals(data.get(PENDING_INVITE_TOKEN_KEY), TOKEN);
});
Deno.test("simultaneous consumers redeem once; existing member also opens the group", async () => {
  const { handoff } = setup();
  await handoff.save(TOKEN);
  let calls = 0;
  const input = consumer({ redeem: async () => {
    calls++;
    return { status: "already_member" as const, group_id: "group-1" };
  } });
  await Promise.all([handoff.consume(input), handoff.consume(input)]);
  assertEquals(calls, 1);
  assertEquals(input.opened, ["group-1"]);
});
Deno.test("expired and invalid invites show actionable fallback and are consumed", async () => {
  for (const expired of [true, false]) {
    const { handoff, data } = setup();
    await handoff.save(TOKEN);
    const input = consumer({ redeem: async () => {
      if (!expired) throw { message: "Invalid invite link", code: "P0001" };
      return { status: "expired" as const, group_id: "group-1" };
    } });
    await handoff.consume(input);
    assertEquals(input.opened, []);
    assertEquals(input.failures, [inviteFailure(expired ? "expired" : { message: "Invalid invite link" })]);
    assertEquals(data.has(PENDING_INVITE_TOKEN_KEY), false);
  }
  assertEquals(inviteFailure("expired").message, "This invite link has expired. Ask for a new one.");
  assertEquals(inviteFailure({ message: "Invalid invite link" }).message,
    "This invite link isn't working anymore. Ask whoever invited you to send a new one.");
});
Deno.test("network failure keeps the invite for retry and never exposes raw messages", async () => {
  const { handoff, data } = setup();
  await handoff.save(TOKEN);
  const input = consumer({ redeem: async () => { throw new Error(`Network ${TOKEN}`); } });
  await handoff.consume(input);
  assertEquals(data.get(PENDING_INVITE_TOKEN_KEY), TOKEN);
  assertEquals(JSON.stringify(input.failures).includes(TOKEN), false);
  await handoff.consume(consumer());
  assertEquals(data.has(PENDING_INVITE_TOKEN_KEY), false);
});
Deno.test("a second invite arriving during redemption survives the first and is opened", async () => {
  const { handoff } = setup();
  await handoff.save(TOKEN);
  const redeemed: string[] = [];
  const input = consumer({ redeem: async (token: string) => {
    redeemed.push(token);
    if (token === TOKEN) await handoff.save(SECOND);
    return { status: "joined" as const, group_id: token === TOKEN ? "group-1" : "group-2" };
  } });
  await handoff.consume(input);
  assertEquals(redeemed, [TOKEN, SECOND]);
  assertEquals(input.opened, ["group-2"]);
});
Deno.test("sign-out during redemption retains intent and does not navigate the next session", async () => {
  const { handoff, data } = setup();
  await handoff.save(TOKEN);
  let current = true;
  const input = consumer({ isCurrent: () => current, redeem: async () => {
    current = false;
    return { status: "joined" as const, group_id: "group-1" };
  } });
  await handoff.consume(input);
  assertEquals(input.opened, []);
  assertEquals(data.get(PENDING_INVITE_TOKEN_KEY), TOKEN);
});

Deno.test("a new auth session queued during redemption resumes after the old session ends", async () => {
  const { handoff, data } = setup();
  await handoff.save(TOKEN);
  let current = true;
  let release!: () => void;
  let started!: () => void;
  const start = new Promise<void>((resolve) => { started = resolve; });
  const wait = new Promise<void>((resolve) => { release = resolve; });
  const old = consumer({ isCurrent: () => current, redeem: async () => {
    started();
    await wait;
    return { status: "joined" as const, group_id: "group-1" };
  } });
  const first = handoff.consume(old);
  await start;
  current = false;
  const next = consumer();
  const second = handoff.consume(next);
  release();
  await Promise.all([first, second]);
  assertEquals(old.opened, []);
  assertEquals(next.opened, ["group-1"]);
  assertEquals(data.has(PENDING_INVITE_TOKEN_KEY), false);
});

Deno.test("navigation failure retains intent even after membership was created", async () => {
  const { handoff, data } = setup();
  await handoff.save(TOKEN);
  await handoff.consume(consumer({ openGroup: async () => { throw new Error("offline"); } }));
  assertEquals(data.get(PENDING_INVITE_TOKEN_KEY), TOKEN);
  const retry = consumer({ redeem: async () => ({ status: "already_member" as const, group_id: "group-1" }) });
  await handoff.consume(retry);
  assertEquals(retry.opened, ["group-1"]);
  assertEquals(data.has(PENDING_INVITE_TOKEN_KEY), false);
});

Deno.test("invalid input never overwrites a saved invite and cancelled links have fixed copy", async () => {
  const { handoff, data } = setup();
  await handoff.save(TOKEN);
  assertEquals(await handoff.save("not-an-invite"), false);
  assertEquals(data.get(PENDING_INVITE_TOKEN_KEY), TOKEN);
  assertEquals(inviteFailure({ message: "This invite link has already been used or cancelled" }).reason, "invalid");
});

Deno.test("a late duplicate referrer lookup cannot resurrect a completed install invite", async () => {
  const { handoff, data } = setup();
  let release!: (value: string) => void;
  const slow = handoff.restoreInstallReferrer(() => new Promise<string>((resolve) => { release = resolve; }));
  await handoff.restoreInstallReferrer(async () => `invite_token=${TOKEN}`);
  await handoff.consume(consumer());
  release(`invite_token=${TOKEN}`);
  await slow;
  assertEquals(data.has(PENDING_INVITE_TOKEN_KEY), false);
});

// Optional "Is this you?" claim step for links made for one named person.
const PREVIEW = {
  group_name: "Flat", inviter_first_name: "Olivia", person_name: "Dev", member_count: 3, claimable: true,
};
function claimConsumer(answer: "yes" | "not_me" | "later", overrides = {}) {
  const calls: string[] = [];
  const claimed: string[] = [];
  const base = consumer({
    redeem: async (_token: string) => { calls.push("redeem"); return { status: "joined" as const, group_id: "group-1" }; },
  });
  return Object.assign(base, {
    calls, claimed,
    claimEnabled: true,
    getClaimPreview: async (_token: string) => { calls.push("preview"); return PREVIEW; },
    askClaim: async () => { calls.push("ask"); return answer; },
    claim: async (_token: string) => { calls.push("claim"); return { status: "claimed" as const, group_id: "group-1" }; },
    onClaimed: (groupId: string) => { claimed.push(groupId); },
  }, overrides);
}

Deno.test("claim: yes claims the person and opens the group without redeeming", async () => {
  const { handoff, data } = setup();
  await handoff.save(TOKEN);
  const input = claimConsumer("yes");
  await handoff.consume(input);
  assertEquals(input.calls, ["preview", "ask", "claim"]);
  assertEquals(input.claimed, ["group-1"]);
  assertEquals(input.joined, []);
  assertEquals(input.opened, ["group-1"]);
  assertEquals(data.has(PENDING_INVITE_TOKEN_KEY), false);
});

Deno.test("claim: yes without onClaimed reports joined", async () => {
  const { handoff } = setup();
  await handoff.save(TOKEN);
  const input = claimConsumer("yes", { onClaimed: undefined });
  await handoff.consume(input);
  assertEquals(input.joined, ["joined"]);
  assertEquals(input.opened, ["group-1"]);
});

Deno.test("claim: not me redeems as today and joins as a new person", async () => {
  const { handoff, data } = setup();
  await handoff.save(TOKEN);
  const input = claimConsumer("not_me");
  await handoff.consume(input);
  assertEquals(input.calls, ["preview", "ask", "redeem"]);
  assertEquals(input.joined, ["joined"]);
  assertEquals(input.claimed, []);
  assertEquals(input.opened, ["group-1"]);
  assertEquals(data.has(PENDING_INVITE_TOKEN_KEY), false);
});

Deno.test("claim: later keeps the invite and does nothing else", async () => {
  const { handoff, data } = setup();
  await handoff.save(TOKEN);
  const input = claimConsumer("later");
  await handoff.consume(input);
  assertEquals(input.calls, ["preview", "ask"]);
  assertEquals(input.opened, []);
  assertEquals(input.failures, []);
  assertEquals(data.get(PENDING_INVITE_TOKEN_KEY), TOKEN);
});

Deno.test("claim: off, missing or incomplete claim step redeems exactly as before", async () => {
  for (const overrides of [
    { claimEnabled: false },
    { claimEnabled: undefined },
    { claim: undefined },
    { askClaim: undefined },
    { getClaimPreview: undefined },
  ]) {
    const { handoff, data } = setup();
    await handoff.save(TOKEN);
    const input = claimConsumer("yes", overrides);
    await handoff.consume(input);
    assertEquals(input.calls, ["redeem"]);
    assertEquals(input.joined, ["joined"]);
    assertEquals(input.opened, ["group-1"]);
    assertEquals(data.has(PENDING_INVITE_TOKEN_KEY), false);
  }
});

Deno.test("claim: no preview row or an unclaimable preview redeems without asking", async () => {
  for (const preview of [null, { ...PREVIEW, claimable: false }]) {
    const { handoff } = setup();
    await handoff.save(TOKEN);
    const input = claimConsumer("yes", {
      getClaimPreview: async () => { input.calls.push("preview"); return preview; },
    });
    await handoff.consume(input);
    assertEquals(input.calls, ["preview", "redeem"]);
    assertEquals(input.opened, ["group-1"]);
  }
});

Deno.test("claim: a preview lookup failure keeps the invite for retry and never redeems", async () => {
  const { handoff, data } = setup();
  await handoff.save(TOKEN);
  const input = claimConsumer("yes", {
    getClaimPreview: async () => { throw new Error(`Network ${TOKEN}`); },
  });
  await handoff.consume(input);
  assertEquals(input.calls, []);
  assertEquals(input.failures, [inviteFailure(new Error("offline"))]);
  assertEquals(JSON.stringify(input.failures).includes(TOKEN), false);
  assertEquals(data.get(PENDING_INVITE_TOKEN_KEY), TOKEN);
});

Deno.test("claim: returned already_member opens the group like today", async () => {
  const { handoff } = setup();
  await handoff.save(TOKEN);
  const input = claimConsumer("yes", {
    claim: async () => ({ status: "already_member" as const, group_id: "group-1" }),
  });
  await handoff.consume(input);
  assertEquals(input.joined, ["already_member"]);
  assertEquals(input.opened, ["group-1"]);
});

Deno.test("claim: returned expired shows the expired copy and drops the invite", async () => {
  const { handoff, data } = setup();
  await handoff.save(TOKEN);
  const input = claimConsumer("yes", { claim: async () => ({ status: "expired" as const }) });
  await handoff.consume(input);
  assertEquals(input.failures, [inviteFailure("expired")]);
  assertEquals(input.opened, []);
  assertEquals(data.has(PENDING_INVITE_TOKEN_KEY), false);
});

Deno.test("claim: each refusal maps to fixed copy and only network errors keep the invite", async () => {
  const cases: [string, string, boolean][] = [
    ["invalid", "invalid", true],
    ["used", "invalid", true],
    ["not_claimable", "not_claimable", true],
    ["already_member", "already_member", true],
    ["GUEST_SIGNIN_REQUIRED", "unavailable", false],
    ["not_authenticated", "unavailable", false],
    [`Failed to fetch ${TOKEN}`, "unavailable", false],
  ];
  for (const [code, reason, terminal] of cases) {
    const { handoff, data } = setup();
    await handoff.save(TOKEN);
    const input = claimConsumer("yes", {
      claim: async () => { throw { message: code, code: "P0001" }; },
    });
    await handoff.consume(input);
    const failure = input.failures[0] as { reason: string; terminal: boolean; message: string };
    assertEquals(failure.reason, reason, code);
    assertEquals(failure.terminal, terminal, code);
    assertEquals(failure.message.includes(code), false, code);
    assertEquals(input.opened, []);
    assertEquals(data.has(PENDING_INVITE_TOKEN_KEY), !terminal, code);
  }
  assertEquals(inviteFailure({ message: "not_claimable" }).message,
    "This invite can't be used to join as this person anymore. Ask whoever invited you to send a new one.");
  assertEquals(inviteFailure({ message: "already_member" }).message,
    "You already have a place in this group, so you can't join as someone else. Ask the group owner if something looks wrong.");
  // Exact codes only: longer messages that merely contain a code stay generic.
  assertEquals(inviteFailure({ message: "user is not_claimable here" }).reason, "unavailable");
});

Deno.test("claim: sign-out while asking keeps the invite and does not claim", async () => {
  const { handoff, data } = setup();
  await handoff.save(TOKEN);
  let current = true;
  const input = claimConsumer("yes", { isCurrent: () => current });
  input.askClaim = async () => { input.calls.push("ask"); current = false; return "yes"; };
  await handoff.consume(input);
  assertEquals(input.calls, ["preview", "ask"]);
  assertEquals(input.opened, []);
  assertEquals(data.get(PENDING_INVITE_TOKEN_KEY), TOKEN);
});

// --- invite_claim setting still loading -----------------------------------

Deno.test("setting pending: a saved invite is not redeemed or claimed until the setting loads", async () => {
  const { handoff, data } = setup();
  await handoff.save(TOKEN);
  const calls: string[] = [];
  const pending = consumer({
    claimSettingPending: true,
    redeem: async () => { calls.push("redeem"); return { status: "joined" as const, group_id: "group-1" }; },
  });
  await handoff.consume(pending);
  assertEquals(calls, [], "never redeemed while the setting is unknown");
  assertEquals(pending.opened, []);
  assertEquals(pending.failures, []);
  assertEquals(data.get(PENDING_INVITE_TOKEN_KEY), TOKEN, "the invite stays saved");

  // Loaded and on: the "Is that you?" step runs first, then the claim.
  const on = claimConsumer("yes", { claimSettingPending: false });
  await handoff.consume(on);
  assertEquals(on.calls, ["preview", "ask", "claim"]);
  assertEquals(on.opened, ["group-1"]);
  assertEquals(data.has(PENDING_INVITE_TOKEN_KEY), false);
});

Deno.test("setting pending, then loaded off (or waited out): redeems exactly as today", async () => {
  const { handoff, data } = setup();
  await handoff.save(TOKEN);
  await handoff.consume(consumer({ claimSettingPending: true }));
  assertEquals(data.get(PENDING_INVITE_TOKEN_KEY), TOKEN);
  const off = consumer({ claimSettingPending: false });
  await handoff.consume(off);
  assertEquals(off.joined, ["joined"]);
  assertEquals(off.opened, ["group-1"]);
  assertEquals(data.has(PENDING_INVITE_TOKEN_KEY), false);
});

Deno.test("setting pending: guests still get the sign-in prompt and the invite stays saved", async () => {
  const { handoff, data } = setup();
  await handoff.save(TOKEN);
  let prompted = false;
  await handoff.consume(consumer({ isGuest: true, claimSettingPending: true, requestSignIn: () => { prompted = true; } }));
  assertEquals(prompted, true);
  assertEquals(data.get(PENDING_INVITE_TOKEN_KEY), TOKEN);
});

Deno.test("setting pending with no saved invite: nothing to wait for", async () => {
  const { handoff } = setup();
  const input = consumer({ claimSettingPending: true });
  await handoff.consume(input);
  assertEquals(input.opened, []);
  assertEquals(input.failures, []);
});
