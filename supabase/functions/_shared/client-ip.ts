/**
 * Client IP helpers for per-IP rate limits (WhatsApp OTP, guest start).
 * Pure: no env, no network. Callers never log the raw IP.
 */

/**
 * Client IP for per-IP rate limits.
 *
 * Prefer `x-real-ip`: the Supabase stack/API gateway sets this to the TCP peer
 * and replaces any client-supplied value. Else use the **rightmost**
 * `x-forwarded-for` hop (platform-appended). Never use the leftmost XFF entry —
 * clients can spoof it. Do not trust `cf-connecting-ip` here: hosted Edge
 * Functions are not documented to expose a Cloudflare-verified client IP.
 *
 * @see https://github.com/supabase/cli/pull/7345 (gateway appends peer to XFF / sets X-Real-IP)
 */
export function extractClientIp(req: Request): string | null {
  const realIp = req.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;

  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    const hops = forwarded.split(',').map((part) => part.trim()).filter(Boolean);
    if (hops.length > 0) return hops[hops.length - 1];
  }
  return null;
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** SHA-256 hex fingerprint of IP + server salt (pepper). */
export async function hashRequestIp(
  ip: string,
  salt: string,
): Promise<string> {
  const material = `${salt.trim()}:ip:${ip.trim()}`;
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(material),
  );
  return toHex(digest);
}
