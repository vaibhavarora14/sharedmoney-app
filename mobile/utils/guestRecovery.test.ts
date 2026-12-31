import { assertEquals } from "jsr:@std/assert@1";
import { startGuestSession, type GuestStartTokens } from "./guestStart.ts";

// An install survives remounts. Only the opaque attempt reference is journaled.
// The fake server holds synthetic replies and never contacts a real account.
function fixture() {
  const tokens = { access_token: "synthetic", refresh_token: "synthetic-refresh" };
  type Stored = GuestStartTokens & { user: { id: string; is_anonymous: boolean } };
  const guest = { ...tokens, user: { id: "guest", is_anonymous: true } };
  const state = {
    pending: null as string | null, saved: null as Stored | null, creates: 0, checks: 0, writes: 0,
    stall: false, wrongUser: false, loseClaim: false, current: true, lookup: "created" as "created" | "unknown" | "not-created",
    loseReply: false, loseSave: false, writeThenThrow: false, stale: false, corrupt: false,
  };
  const create = async () => {
    state.creates++;
    if (state.stall) await new Promise<void>(() => {});
    if (state.stale) state.current = false;
    if (state.loseReply) throw new Error("reply lost");
    return tokens;
  };
  const save = async (pair: GuestStartTokens) => {
    state.writes++;
    if (!state.loseSave) state.saved = { ...guest, ...pair };
    if (state.wrongUser && state.saved) state.saved.user = { id: "other", is_anonymous: true };
    if (state.corrupt && state.saved) state.saved.refresh_token = "different";
    if (state.writeThenThrow) throw new Error("ack lost");
    return { error: null };
  };
  function mount() {
    const deps = {
      platform: "web", siteKey: "key",
      getCaptchaToken: async () => { state.checks++; return "synthetic-proof"; },
      postGuestStart: create, setSession: save,
      recovery: {
        scope: state, timeoutMs: 25,
        install: async (_id: string, pair: GuestStartTokens) => save(pair),
        isCurrent: () => state.current,
        readSession: async () => state.saved,
        pending: async () => state.pending,
        claim: async () => {
          if (state.pending) return null;
          if (!state.loseClaim) state.pending = "attempt";
          return "attempt";
        },
        finish: async (id: string) => {
          if (state.pending !== id) throw new Error("stale");
          state.pending = null;
        },
        create: async (_id: string, proof: string) => {
          if (!proof) throw new Error("unbound");
          return { tokens: await create(), guestId: "guest" };
        },
        lookup: async (id: string) => {
          if (id !== state.pending) throw new Error("wrong attempt");
          return state.lookup === "created"
            ? { status: "created" as const, tokens, guestId: "guest" }
            : { status: state.lookup };
        },
      },
    };
    return () => startGuestSession(deps).then(r => r.ok, () => false);
  }
  return { state, mount, guest };
}

Deno.test("concurrent starts issue one creation and one save", async () => {
  const { state, mount } = fixture();
  const tap = mount();
  const results = await Promise.all([tap(), tap(), mount()()]);
  assertEquals(state.creates, 1);
  assertEquals(state.writes, 1);
  assertEquals(results.some(Boolean), true);
});

Deno.test("lost reply and unknown lookup survive reopen without another creation", async () => {
  const { state, mount } = fixture();
  state.loseReply = true;
  assertEquals(await mount()(), false);
  state.lookup = "unknown";
  assertEquals(await mount()(), false);
  assertEquals(state.creates, 1);
  state.lookup = "created";
  assertEquals(await mount()(), true);
  assertEquals([state.creates, state.checks, state.writes], [1, 1, 1]);
  assertEquals(state.pending, null);
});

Deno.test("only a definitive non-creation allows a fresh manual attempt", async () => {
  const { state, mount } = fixture();
  state.pending = "attempt";
  state.lookup = "not-created";
  assertEquals(await mount()(), false);
  assertEquals(state.pending, null);
  assertEquals(state.creates, 0);
  assertEquals(await mount()(), true);
  assertEquals(state.creates, 1);
});

Deno.test("silent storage loss requires readback and recovery of the same guest", async () => {
  const { state, mount, guest } = fixture();
  state.loseSave = true;
  assertEquals(await mount()(), false);
  state.loseSave = false;
  assertEquals(await mount()(), true);
  assertEquals(state.saved, guest);
  assertEquals(await mount()(), true);
  assertEquals([state.creates, state.writes], [1, 2]);
});

Deno.test("a saved session with a lost acknowledgement is reconciled", async () => {
  const { state, mount } = fixture();
  state.writeThenThrow = true;
  await mount()();
  assertEquals(await mount()(), true);
  assertEquals([state.pending, state.creates, state.writes], [null, 1, 1]);
});

Deno.test("stale completion cannot install a guest", async () => {
  const { state, mount } = fixture();
  state.stale = true;
  assertEquals(await mount()(), false);
  assertEquals(state.writes, 0);
});

Deno.test("registered account cannot be displaced by pending recovery", async () => {
  const { state, mount, guest } = fixture();
  state.pending = "attempt";
  state.saved = { ...guest, user: { id: "account", is_anonymous: false } };
  assertEquals(await mount()(), false);
  assertEquals([state.creates, state.writes], [0, 0]);
});

Deno.test("mismatched persisted pair cannot pass or authorize a second creation", async () => {
  const { state, mount } = fixture();
  state.corrupt = true;
  assertEquals(await mount()(), false);
  assertEquals(await mount()(), false);
  assertEquals([state.creates, state.writes], [1, 1]);
});

Deno.test("a lost journal write prevents the creation request", async () => {
  const { state, mount } = fixture();
  state.loseClaim = true;
  assertEquals(await mount()(), false);
  assertEquals(state.creates, 0);
});

Deno.test("readback must match the expected anonymous identity, not just the pair", async () => {
  const { state, mount } = fixture();
  state.wrongUser = true;
  assertEquals(await mount()(), false);
  assertEquals(state.pending, "attempt");
});

Deno.test("stalled creation releases the local lock but keeps the durable attempt", async () => {
  const { state, mount } = fixture();
  state.stall = true;
  assertEquals(await mount()(), false);
  assertEquals(state.pending, "attempt");
  state.stall = false;
  assertEquals(await mount()(), true);
  assertEquals(state.creates, 1);
});
