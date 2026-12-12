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
export type InviteFailure = {
  reason: "expired" | "invalid" | "unavailable";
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
  if (/invalid invite link|invite link.*(?:used|cancelled)/i.test(message)) {
    return { reason: "invalid", terminal: true, message: "This invite link isn't working anymore. Ask whoever invited you to send a new one." };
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
};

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
          try {
            const result = await input.redeem(token);
            if (!input.isCurrent()) return;
            if (result.status === "expired") {
              input.onFailure(inviteFailure("expired"));
            } else {
              input.onJoined(result.status, result.group_id);
              if (await read() === token) await input.openGroup(result.group_id);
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
