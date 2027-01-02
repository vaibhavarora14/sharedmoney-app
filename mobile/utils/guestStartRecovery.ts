/**
 * Guest start recovery adapter (#817): implements GuestStartRecovery from
 * ./guestStart against the guest-start and guest-start-lookup Edge
 * Functions.
 *
 * Wired into the web guest start by guestStartFlow.ts (#809). The server gate
 * (recovery_enabled, default off) decides whether it applies.
 * No UI, copy, or journey change; errors reuse the existing guest messages.
 *
 * Local storage (injected, e.g. Web Storage on web):
 *   sharedmoney.guestStart.installation.v1  installation proof (hex64), once per install
 *   sharedmoney.guestStart.pending.v1       one attempt journal until finish:
 *     { v, attemptId, attemptProof, claimWindow, privateKeyJwk, publicKey }
 * Never stored: the Turnstile token, bearer session tokens, the receipt.
 *
 * Receipt decryption: ECDH P-256 (attempt private key × server ephemeral
 * public key) → HKDF-SHA-256 → AES-256-GCM, AAD bound to this installation,
 * attempt, and guest user. A receipt for any other installation, attempt,
 * or user fails to decrypt.
 *
 * Fail closed: unreadable storage throws; a corrupt journal makes pending()
 * return "" (the orchestrator refuses to start). Nothing here retries a
 * creation automatically.
 *
 * Pure: no React Native imports, so Deno tests can run it.
 */
import {
  type GuestReceipt,
  type GuestStartLookupResult,
  type GuestStartRecovery,
  type GuestStartTokens,
  GUEST_START_FAILED_MESSAGE,
  GUEST_START_NETWORK_MESSAGE,
  GUEST_START_TIMEOUT_MESSAGE,
  GUEST_START_UNAVAILABLE_MESSAGE,
  GuestStartError,
  guestStartErrorFromResponse,
  type SavedGuest,
} from "./guestStart";
import { handleUpgradeRequired, type UpgradeTrigger } from "./upgradeRequired";

export const INSTALLATION_STORAGE_KEY = "sharedmoney.guestStart.installation.v1";
export const PENDING_STORAGE_KEY = "sharedmoney.guestStart.pending.v1";

const INSTALLATION_HASH_DOMAIN = "sharedmoney:guest-start-recovery:install:v1:";
const ATTEMPT_PROOF_HASH_DOMAIN = "sharedmoney:guest-start-recovery:attempt:v1:";
const RECEIPT_HKDF_INFO = "sharedmoney:guest-start-recovery:receipt:v1";
const RECEIPT_ALG = "ECDH-P256+HKDF-SHA256+A256GCM";

/** Receipts live 15 minutes on the server; the margin covers clock drift. */
export const RECOVERY_WINDOW_MS = 20 * 60_000;

const HEX64 = /^[0-9a-f]{64}$/;
const KEY_ID = /^[A-Za-z0-9_-]{1,32}$/;
const SIG = /^[A-Za-z0-9_-]{43}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;

/** Sync (Web Storage) or async (AsyncStorage-style) key-value storage. */
export interface RecoveryStorage {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem(key: string): void | Promise<void>;
}

export interface ClaimWindow {
  issuedAt: number;
  keyId: string;
  sig: string;
}

interface Journal {
  v: 1;
  attemptId: string;
  attemptProof: string;
  claimWindow: ClaimWindow;
  privateKeyJwk: JsonWebKey;
  publicKey: string;
}

export interface GuestStartRecoveryOptions {
  apiUrl: string | undefined;
  storage: RecoveryStorage;
  /** Validated saved session, null when none; throws on unreadable storage. */
  readSession: () => Promise<SavedGuest | null>;
  /** Persist tokens as the current session (e.g. supabase.auth.setSession). */
  setSession: (tokens: GuestStartTokens) => Promise<{ error: Error | null }>;
  appVersion?: string;
  fetchImpl?: typeof fetch;
  crypto?: Crypto;
  timeoutMs?: number;
  isCurrent?: () => boolean;
  scope?: object;
  onUpgradeRequired?: UpgradeTrigger;
  now?: () => number;
}

function failed(status: number | null = null): GuestStartError {
  return new GuestStartError(GUEST_START_FAILED_MESSAGE, "GUEST_START_FAILED", status);
}

function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return Array.from(view, (b) => b.toString(16).padStart(2, "0")).join("");
}

function base64UrlEncode(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (const b of view) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(value: unknown) {
  if (typeof value !== "string" || !value || !B64URL.test(value) || value.length % 4 === 1) {
    return null;
  }
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (value.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return base64UrlEncode(out) === value ? out : null;
  } catch {
    return null;
  }
}

function parseClaimWindow(value: unknown): ClaimWindow | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.issuedAt !== "number" || !Number.isSafeInteger(v.issuedAt) || v.issuedAt <= 0) {
    return null;
  }
  if (typeof v.keyId !== "string" || !KEY_ID.test(v.keyId)) return null;
  if (typeof v.sig !== "string" || !SIG.test(v.sig)) return null;
  return { issuedAt: v.issuedAt, keyId: v.keyId, sig: v.sig };
}

function parseJournal(raw: string): Journal | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const j = value as Record<string, unknown>;
  const claimWindow = parseClaimWindow(j.claimWindow);
  const jwk = j.privateKeyJwk as Record<string, unknown> | undefined;
  if (
    j.v !== 1 || typeof j.attemptId !== "string" || !HEX64.test(j.attemptId) ||
    typeof j.attemptProof !== "string" || !HEX64.test(j.attemptProof) || !claimWindow ||
    !jwk || typeof jwk !== "object" || jwk.kty !== "EC" || jwk.crv !== "P-256" ||
    typeof jwk.d !== "string" || typeof j.publicKey !== "string" || !base64UrlDecode(j.publicKey)
  ) {
    return null;
  }
  return {
    v: 1,
    attemptId: j.attemptId,
    attemptProof: j.attemptProof,
    claimWindow,
    privateKeyJwk: jwk as JsonWebKey,
    publicKey: j.publicKey,
  };
}

/** Structural JSON equality for journal readback (key order independent). */
function sameJournal(a: Journal, b: Journal | null): boolean {
  if (!b) return false;
  return a.attemptId === b.attemptId && a.attemptProof === b.attemptProof &&
    a.publicKey === b.publicKey && a.claimWindow.issuedAt === b.claimWindow.issuedAt &&
    a.claimWindow.keyId === b.claimWindow.keyId && a.claimWindow.sig === b.claimWindow.sig &&
    a.privateKeyJwk.d === b.privateKeyJwk.d && a.privateKeyJwk.x === b.privateKeyJwk.x &&
    a.privateKeyJwk.y === b.privateKeyJwk.y;
}

function savedGuest(session: SavedGuest | null): session is SavedGuest {
  return Boolean(
    session?.user?.is_anonymous === true && session.user.id &&
      session.access_token && session.refresh_token,
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createGuestStartRecovery(options: GuestStartRecoveryOptions): GuestStartRecovery {
  const storage = options.storage;
  const fetchImpl = options.fetchImpl ?? fetch;
  const scope = options.scope ?? {};
  const isCurrent = options.isCurrent ?? (() => true);
  const now = options.now ?? Date.now;
  // Outcomes learned on this tap. Never persisted.
  const receipts = new Map<string, GuestReceipt>();
  const notCreated = new Set<string>();

  function subtle(): SubtleCrypto {
    const c = options.crypto ?? globalThis.crypto;
    if (!c?.subtle || typeof c.getRandomValues !== "function") throw failed();
    return c.subtle;
  }

  function randomHex64(): string {
    const c = options.crypto ?? globalThis.crypto;
    const bytes = new Uint8Array(32);
    c.getRandomValues(bytes);
    return toHex(bytes);
  }

  async function sha256Hex(text: string): Promise<string> {
    return toHex(await subtle().digest("SHA-256", new TextEncoder().encode(text)));
  }

  async function readJournal(): Promise<{ raw: string | null; journal: Journal | null }> {
    const raw = await storage.getItem(PENDING_STORAGE_KEY);
    if (raw === null || raw === undefined) return { raw: null, journal: null };
    return { raw, journal: parseJournal(raw) };
  }

  /** Pending attempt id; "" for a corrupt journal (fail closed). */
  async function pendingId(): Promise<string | null> {
    const { raw, journal } = await readJournal();
    if (raw === null) return null;
    return journal ? journal.attemptId : "";
  }

  async function journalFor(id: string): Promise<Journal> {
    const { journal } = await readJournal();
    if (!journal || journal.attemptId !== id) throw failed();
    return journal;
  }

  async function readInstallationProof(): Promise<string | null> {
    const value = await storage.getItem(INSTALLATION_STORAGE_KEY);
    return typeof value === "string" && HEX64.test(value) ? value : null;
  }

  async function installationProofOrCreate(): Promise<string> {
    const existing = await readInstallationProof();
    if (existing) return existing;
    const created = randomHex64();
    await storage.setItem(INSTALLATION_STORAGE_KEY, created);
    if ((await readInstallationProof()) !== created) throw failed();
    return created;
  }

  async function post(path: string, body: unknown, signal: AbortSignal): Promise<unknown> {
    if (!options.apiUrl) {
      throw new GuestStartError(GUEST_START_UNAVAILABLE_MESSAGE, "GUEST_START_UNAVAILABLE");
    }
    let response: Response;
    try {
      response = await fetchImpl(`${options.apiUrl}/${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(options.appVersion ? { "X-App-Version": options.appVersion } : {}),
        },
        body: JSON.stringify(body),
        signal,
      });
    } catch (networkError) {
      const name = (networkError as { name?: string } | null)?.name ?? "";
      if (signal.aborted || name === "AbortError" || name === "TimeoutError") {
        throw new GuestStartError(GUEST_START_TIMEOUT_MESSAGE, "TIMEOUT_ERROR");
      }
      throw new GuestStartError(GUEST_START_NETWORK_MESSAGE, "NETWORK_ERROR");
    }
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (!response.ok) {
      handleUpgradeRequired(response.status, payload, options.onUpgradeRequired);
      throw guestStartErrorFromResponse(response.status, payload, response.headers?.get("Retry-After"));
    }
    return payload;
  }

  function assertLive(signal: AbortSignal): void {
    if (signal.aborted || !isCurrent()) {
      throw new GuestStartError(GUEST_START_TIMEOUT_MESSAGE, "TIMEOUT_ERROR");
    }
  }

  /** Decrypt a receipt envelope with this attempt's private key. */
  async function openReceipt(
    journal: Journal,
    installationProof: string,
    guestId: unknown,
    envelope: unknown,
  ): Promise<GuestReceipt> {
    if (typeof guestId !== "string" || !UUID.test(guestId)) throw failed(200);
    const e = (envelope && typeof envelope === "object" ? envelope : {}) as Record<string, unknown>;
    const epk = base64UrlDecode(e.epk);
    const salt = base64UrlDecode(e.salt);
    const nonce = base64UrlDecode(e.nonce);
    const ct = base64UrlDecode(e.ct);
    if (
      e.v !== 1 || e.alg !== RECEIPT_ALG || !epk || epk.length !== 65 || !salt ||
      salt.length !== 32 || !nonce || nonce.length !== 12 || !ct || ct.length < 17
    ) {
      throw failed(200);
    }
    const s = subtle();
    let plaintext: unknown;
    try {
      const privateKey = await s.importKey(
        "jwk",
        journal.privateKeyJwk,
        { name: "ECDH", namedCurve: "P-256" },
        false,
        ["deriveBits"],
      );
      const serverKey = await s.importKey("raw", epk, { name: "ECDH", namedCurve: "P-256" }, false, []);
      const shared = await s.deriveBits({ name: "ECDH", public: serverKey }, privateKey, 256);
      const hkdf = await s.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
      const aesKey = await s.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt, info: new TextEncoder().encode(RECEIPT_HKDF_INFO) },
        hkdf,
        { name: "AES-GCM", length: 256 },
        false,
        ["decrypt"],
      );
      const installationHash = await sha256Hex(INSTALLATION_HASH_DOMAIN + installationProof);
      const aad = new TextEncoder().encode(`${installationHash}:${journal.attemptId}:${guestId}`);
      const clear = await s.decrypt(
        { name: "AES-GCM", iv: nonce, additionalData: aad, tagLength: 128 },
        aesKey,
        ct,
      );
      plaintext = JSON.parse(new TextDecoder().decode(clear));
    } catch {
      throw failed(200);
    }
    const p = (plaintext && typeof plaintext === "object" ? plaintext : {}) as Record<string, unknown>;
    if (
      p.guest_user_id !== guestId || typeof p.access_token !== "string" || !p.access_token ||
      typeof p.refresh_token !== "string" || !p.refresh_token
    ) {
      throw failed(200);
    }
    return { guestId, tokens: { access_token: p.access_token, refresh_token: p.refresh_token } };
  }

  async function lookupBody(journal: Journal, action: "lookup" | "ack") {
    const installationProof = await readInstallationProof();
    if (!installationProof) throw failed();
    return {
      installationProof,
      body: {
        action,
        installationProof,
        attemptId: journal.attemptId,
        attemptProof: journal.attemptProof,
        claimWindow: journal.claimWindow,
      },
    };
  }

  return {
    scope,
    timeoutMs: options.timeoutMs,
    isCurrent,
    readSession: () => options.readSession(),

    pending: pendingId,

    async claim(signal) {
      const { raw } = await readJournal();
      if (raw !== null) return null;
      const s = subtle();
      const installationProof = await installationProofOrCreate();
      const attemptId = randomHex64();
      const attemptProof = randomHex64();
      const attemptProofHash = await sha256Hex(ATTEMPT_PROOF_HASH_DOMAIN + attemptProof);
      const pair = await s.generateKey(
        { name: "ECDH", namedCurve: "P-256" },
        true,
        ["deriveBits"],
      ) as CryptoKeyPair;
      const [privateKeyJwk, spki] = await Promise.all([
        s.exportKey("jwk", pair.privateKey),
        s.exportKey("spki", pair.publicKey),
      ]);
      const payload = await post("guest-start-lookup", {
        action: "claim",
        installationProof,
        attemptId,
        attemptProofHash,
      }, signal);
      const p = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
      const claimWindow = parseClaimWindow(p.claimWindow);
      if (p.status !== "claimed" || !claimWindow) throw failed(200);
      assertLive(signal);
      const journal: Journal = {
        v: 1,
        attemptId,
        attemptProof,
        claimWindow,
        privateKeyJwk,
        publicKey: base64UrlEncode(spki),
      };
      // Re-check: never replace a journal another start wrote meanwhile.
      if ((await readJournal()).raw !== null) return null;
      await storage.setItem(PENDING_STORAGE_KEY, JSON.stringify(journal));
      if (!sameJournal(journal, (await readJournal()).journal)) throw failed();
      return attemptId;
    },

    async create(id, proof, signal) {
      const journal = await journalFor(id);
      const installationProof = await readInstallationProof();
      if (!installationProof) throw failed();
      const attemptProofHash = await sha256Hex(ATTEMPT_PROOF_HASH_DOMAIN + journal.attemptProof);
      const payload = await post("guest-start", {
        captchaToken: proof,
        attemptId: journal.attemptId,
        installationProof,
        attemptProofHash,
        claimWindow: journal.claimWindow,
        wrappingPublicKey: journal.publicKey,
      }, signal);
      const p = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
      if (p.status !== "created") throw failed(200);
      const receipt = await openReceipt(journal, installationProof, p.guestId, p.encryptedReceipt);
      receipts.set(id, receipt);
      return receipt;
    },

    async lookup(id, signal): Promise<GuestStartLookupResult> {
      const journal = await journalFor(id);
      const { installationProof, body } = await lookupBody(journal, "lookup");
      const payload = await post("guest-start-lookup", body, signal);
      const p = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
      if (p.status === "created") {
        const receipt = await openReceipt(journal, installationProof, p.guestId, p.encryptedReceipt);
        receipts.set(id, receipt);
        return { status: "created", ...receipt };
      }
      if (p.status === "not-created") {
        notCreated.add(id);
        return { status: "not-created" };
      }
      if (p.status === "unknown") return { status: "unknown" };
      throw failed(200);
    },

    async install(id, tokens, guestId, signal) {
      try {
        assertLive(signal);
        if ((await pendingId()) !== id) return { error: failed() };
        // Never overwrite a registered or another guest session.
        if ((await options.readSession()) !== null) return { error: failed() };
        const known = receipts.get(id);
        if (
          !known || known.guestId !== guestId || known.tokens.access_token !== tokens.access_token ||
          known.tokens.refresh_token !== tokens.refresh_token
        ) {
          return { error: failed() };
        }
        assertLive(signal);
        return await options.setSession(tokens);
      } catch (error) {
        return { error: error instanceof Error ? error : failed() };
      }
    },

    async finish(id, signal) {
      const { raw, journal } = await readJournal();
      if (raw === null) return;
      if (!journal || journal.attemptId !== id) throw failed();
      if (!notCreated.has(id)) {
        // Acknowledge only a verified, resumable saved session.
        const known = receipts.get(id);
        const saved = await options.readSession();
        if (
          !known || !savedGuest(saved) || saved.user.id !== known.guestId ||
          saved.access_token !== known.tokens.access_token ||
          saved.refresh_token !== known.tokens.refresh_token
        ) {
          throw failed();
        }
        const { body } = await lookupBody(journal, "ack");
        const payload = await post("guest-start-lookup", body, signal);
        const status = (payload as { status?: unknown } | null)?.status;
        if (status !== "acked" && status !== "unknown") throw failed(200);
      }
      assertLive(signal);
      await storage.removeItem(PENDING_STORAGE_KEY);
      if ((await readJournal()).raw !== null) throw failed();
      receipts.delete(id);
      notCreated.delete(id);
    },

    async expired(id) {
      const { journal } = await readJournal();
      return journal?.attemptId === id &&
        now() - journal.claimWindow.issuedAt > RECOVERY_WINDOW_MS;
    },

    async forget(id) {
      if ((await pendingId()) === id) await storage.removeItem(PENDING_STORAGE_KEY);
      receipts.delete(id);
      notCreated.delete(id);
    },
  };
}
