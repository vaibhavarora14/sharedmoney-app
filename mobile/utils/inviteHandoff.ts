/** Durable invite intent shared by native auth, web OAuth and Play first launch. */
export const PENDING_INVITE_TOKEN_KEY = "pending_invite_token";
const INSTALL_REFERRER_CHECKED_KEY = "invite_install_referrer_checked";
const TOKEN = /^[a-f0-9]{64}$/i;

type Storage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<unknown>;
  removeItem(key: string): Promise<unknown>;
};
type RedeemResult = { status: "joined" | "already_member" | "expired"; group_id: string };
/** One row of get_invite_claim_preview: a link made for one named person. */
export type InviteClaimPreview = {
  group_name: string;
  inviter_first_name: string | null;
  person_name: string | null;
  member_count: number;
  /** False for guests and for people who are already in the group. */
  claimable: boolean;
};
/** Result of claim_invite_participant (refusals are thrown as short codes). */
export type InviteClaimResult =
  | { status: "claimed" | "already_member"; group_id: string }
  | { status: "expired"; group_id?: string };
export type InviteClaimAnswer = "yes" | "not_me" | "later";
export type InviteFailure = {
  reason: "expired" | "invalid" | "not_claimable" | "already_member" | "unavailable";
  terminal: boolean;
  message: string;
};

export function inviteTokenFromReferrer(referrer: string): string | null {
  const token = new URLSearchParams(referrer).get("invite_token");
  return token && TOKEN.test(token) ? token.toLowerCase() : null;
}

/** Only fixed copy/enums escape this boundary, never RPC messages or tokens. */
export function inviteFailure(error: unknown): InviteFailure {
  const message = typeof error === "object" && error !== null && "message" in error
    ? String(error.message) : String(error);
  if (message === "expired" || /invite link.*expired/i.test(message)) {
    return { reason: "expired", terminal: true, message: "This invite link has expired. Ask for a new one." };
  }
  if (message === "invalid" || message === "used"
    || /invalid invite link|invite link.*(?:used|cancelled)/i.test(message)) {
    return { reason: "invalid", terminal: true, message: "This invite link isn't working anymore. Ask whoever invited you to send a new one." };
  }
  // Short refusal codes from claim_invite_participant (exact match only).
  if (message === "not_claimable") {
    return { reason: "not_claimable", terminal: true, message: "This invite can't be used to join as this person anymore. Ask whoever invited you to send a new one." };
  }
  if (message === "already_member") {
    return { reason: "already_member", terminal: true, message: "You already have a place in this group, so you can't join as someone else. Ask the group owner if something looks wrong." };
  }
  return { reason: "unavailable", terminal: false, message: "Couldn't join right now. Check your connection and open the invite link again to retry." };
}

type Consumer = {
  ready: boolean;
  isGuest: boolean;
  isCurrent(): boolean;
  redeem(token: string): Promise<RedeemResult>;
  openGroup(id: string): Promise<void>;
  onJoined(status: "joined" | "already_member", groupId: string): void;
  onFailure(failure: InviteFailure): void;
  requestSignIn(): void;
  /**
   * Optional "Is this you?" step for links made for one named person. Used
   * only when claimEnabled is true and all three functions are supplied;
   * otherwise the invite is redeemed exactly as before.
   */
  claimEnabled?: boolean;
  /**
   * True while the invite_claim setting is still loading. A saved invite then
   * stays saved and untouched; call consume again once it has loaded.
   */
  claimSettingPending?: boolean;
  getClaimPreview?(token: string): Promise<InviteClaimPreview | null>;
  askClaim?(preview: InviteClaimPreview): Promise<InviteClaimAnswer>;
  claim?(token: string): Promise<InviteClaimResult>;
  /** Called after a successful claim; falls back to onJoined("joined"). */
  onClaimed?(groupId: string): void;
};

type Outcome =
  | { kind: "joined"; status: "joined" | "already_member"; groupId: string }
  | { kind: "claimed"; groupId: string }
  | { kind: "expired" }
  | { kind: "later" };

/** Runs the optional claim step, then (if not claimed) today's redeem. */
async function resolveInvite(input: Consumer, token: string): Promise<Outcome | null> {
  const { getClaimPreview, askClaim, claim } = input;
  if (input.claimEnabled === true && getClaimPreview && askClaim && claim) {
    const preview = await getClaimPreview(token);
    if (!input.isCurrent()) return null;
    if (preview && preview.claimable) {
      const answer = await askClaim(preview);
      if (!input.isCurrent()) return null;
      if (answer === "later") return { kind: "later" };
      if (answer === "yes") {
        const result = await claim(token);
        if (result.status === "expired") return { kind: "expired" };
        if (result.status === "claimed") return { kind: "claimed", groupId: result.group_id };
        return { kind: "joined", status: "already_member", groupId: result.group_id };
      }
      // "not_me": redeem below and join as a new person.
    }
  }
  const result = await input.redeem(token);
  if (result.status === "expired") return { kind: "expired" };
  return { kind: "joined", status: result.status, groupId: result.group_id };
}

export function createInviteHandoff(storage: Storage) {
  // Serialize read/compare/delete with saves so finishing A cannot erase B.
  let writes: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = writes.then(work);
    writes = next.catch(() => {});
    return next;
  };
  let consuming: Promise<void> | null = null;
  const save = (token: string) => serial(async () => {
    if (!TOKEN.test(token)) return false;
    const normalized = token.toLowerCase();
    if (await storage.getItem(PENDING_INVITE_TOKEN_KEY) === normalized) return false;
    await storage.setItem(PENDING_INVITE_TOKEN_KEY, normalized);
    return true;
  });
  const read = () => serial(() => storage.getItem(PENDING_INVITE_TOKEN_KEY));
  const clear = (token: string) => serial(async () => {
    if (await storage.getItem(PENDING_INVITE_TOKEN_KEY) === token) {
      await storage.removeItem(PENDING_INVITE_TOKEN_KEY);
    }
  });

  return {
    save,
    async restoreInstallReferrer(readReferrer: () => Promise<string>): Promise<boolean> {
      try {
        if (await storage.getItem(INSTALL_REFERRER_CHECKED_KEY)) return false;
        const token = inviteTokenFromReferrer(await readReferrer());
        return await serial(async () => {
          if (await storage.getItem(INSTALL_REFERRER_CHECKED_KEY)) return false;
          let restored = false;
          if (token && !await storage.getItem(PENDING_INVITE_TOKEN_KEY)) {
            await storage.setItem(PENDING_INVITE_TOKEN_KEY, token);
            restored = true;
          }
          // Do not replay an install invite on subsequent launches/sign-ins.
          await storage.setItem(INSTALL_REFERRER_CHECKED_KEY, "1");
          return restored;
        });
      } catch {
        // Play unavailable (including sideloads/Expo Go): retry next launch.
        return false;
      }
    },
    consume(input: Consumer): Promise<void> {
      if (!input.ready) return Promise.resolve();
      if (consuming) return consuming.then(() => this.consume(input));
      consuming = (async () => {
        let token = await read();
        while (token && input.isCurrent()) {
          if (input.isGuest) {
            input.requestSignIn();
            return;
          }
          // Wait for the feature setting before opening a join link.
          if (input.claimSettingPending === true) return;
          try {
            const outcome = await resolveInvite(input, token);
            if (!outcome || !input.isCurrent()) return;
            // "Later": keep the invite saved and stop until the next launch/sign-in.
            if (outcome.kind === "later") return;
            if (outcome.kind === "expired") {
              input.onFailure(inviteFailure("expired"));
            } else {
              if (outcome.kind === "claimed") {
                if (input.onClaimed) input.onClaimed(outcome.groupId);
                else input.onJoined("joined", outcome.groupId);
              } else {
                input.onJoined(outcome.status, outcome.groupId);
              }
              if (await read() === token) await input.openGroup(outcome.groupId);
            }
            if (!input.isCurrent()) return;
            await clear(token);
          } catch (error) {
            if (!input.isCurrent()) return;
            const failure = inviteFailure(error);
            input.onFailure(failure);
            if (failure.terminal) await clear(token);
            // Avoid a retry loop while offline, but handle a newer invite.
            if (await read() === token) return;
          }
          token = await read();
        }
      })().finally(() => { consuming = null; });
      return consuming;
    },
  };
}
