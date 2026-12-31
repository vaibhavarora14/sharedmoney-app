package expo.modules.budgetalertstore

import java.security.MessageDigest
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Budget alert hint format and the remote verification rule (#828).
 * Mirrors shared/budgetAlertHint.ts step for step and uses the same
 * synthetic vectors in its tests.
 */
object BudgetAlertCodec {
  const val EVENT_TYPE = "budget_update"
  const val SIG_DOMAIN = "budget_update_v1"
  const val MAX_FUTURE_SECONDS = 3720L
  const val SEEN_NONCES_CAP = 512
  const val HINT_SECRET_BYTES = 32
  const val TOKEN_BYTES = 16
  const val TOKEN_CHARS = 22
  private const val SECRET_CHARS = 44
  private const val MAX_SAFE_INTEGER = 9007199254740991L

  sealed class Result {
    data class Accept(val nonce: String, val exp: Long, val seenNonces: Map<String, Long>) : Result()
    data class Reject(val reason: String) : Result()
  }

  private fun urlValue(c: Char): Int = when (c) {
    in 'A'..'Z' -> c - 'A'
    in 'a'..'z' -> c - 'a' + 26
    in '0'..'9' -> c - '0' + 52
    '-' -> 62
    '_' -> 63
    else -> -1
  }

  private fun standardValue(c: Char): Int = when (c) {
    in 'A'..'Z' -> c - 'A'
    in 'a'..'z' -> c - 'a' + 26
    in '0'..'9' -> c - '0' + 52
    '+' -> 62
    '/' -> 63
    else -> -1
  }

  private fun decodeBits(chars: CharSequence, value: (Char) -> Int, bytes: Int, trailingBits: Int): ByteArray? {
    val out = ByteArray(bytes)
    var acc = 0
    var bits = 0
    var o = 0
    for (c in chars) {
      val v = value(c)
      if (v < 0) return null
      acc = (acc shl 6) or v
      bits += 6
      if (bits >= 8) {
        bits -= 8
        if (o >= bytes) return null
        out[o++] = ((acc shr bits) and 0xff).toByte()
        acc = acc and ((1 shl bits) - 1)
      }
    }
    if (o != bytes || bits != trailingBits || acc != 0) return null
    return out
  }

  /** Strict 22-character unpadded base64url to 16 bytes (zero trailing bits). */
  fun decodeToken(value: Any?): ByteArray? {
    if (value !is String || value.length != TOKEN_CHARS) return null
    return decodeBits(value, ::urlValue, TOKEN_BYTES, 4)
  }

  /** Strict standard base64 (with one `=`) of a 32-byte hint secret. */
  fun decodeHintSecret(value: Any?): ByteArray? {
    if (value !is String || value.length != SECRET_CHARS || value[SECRET_CHARS - 1] != '=') return null
    return decodeBits(value.subSequence(0, SECRET_CHARS - 1), ::standardValue, HINT_SECRET_BYTES, 2)
  }

  /** Strict `exp`: ASCII digits, no leading zeros, safe integer. */
  fun parseStrictExp(value: Any?): Long? {
    if (value !is String || value.isEmpty() || value.length > 16) return null
    if (value.any { it !in '0'..'9' }) return null
    if (value.length > 1 && value[0] == '0') return null
    val n = value.toLongOrNull() ?: return null
    return if (n in 0..MAX_SAFE_INTEGER) n else null
  }

  fun sigMessage(nonce: String, exp: Long): ByteArray {
    require(exp in 0..MAX_SAFE_INTEGER)
    val text = "$SIG_DOMAIN\u0000$nonce\u0000$exp"
    require(text.all { it.code <= 0x7f })
    return text.toByteArray(Charsets.US_ASCII)
  }

  fun hmacSha256(key: ByteArray, message: ByteArray): ByteArray {
    val mac = Mac.getInstance("HmacSHA256")
    mac.init(SecretKeySpec(key, "HmacSHA256"))
    return mac.doFinal(message)
  }

  /**
   * Steps 1-6 of the remote verification rule. On accept, the caller must
   * persist the returned `seenNonces` before posting. Never throws.
   */
  fun verify(payload: Map<String, Any?>, hintSecret: ByteArray?, seenNonces: Map<String, Long>?, now: Long): Result {
    return try {
      verifyUnsafe(payload, hintSecret, seenNonces, now)
    } catch (_: Throwable) {
      Result.Reject("error")
    }
  }

  private fun verifyUnsafe(payload: Map<String, Any?>, hintSecret: ByteArray?, seenNonces: Map<String, Long>?, now: Long): Result {
    if (now < 0 || now > MAX_SAFE_INTEGER) return Result.Reject("error")

    // 1. Shape.
    if (payload["event_type"] != EVENT_TYPE) return Result.Reject("malformed")
    val nonce = payload["nonce"]
    val nonceBytes = decodeToken(nonce)
    val sigBytes = decodeToken(payload["sig"])
    val exp = parseStrictExp(payload["exp"])
    if (nonceBytes == null || sigBytes == null || exp == null || nonce !is String) {
      return Result.Reject("malformed")
    }

    // 2. Secret present.
    if (hintSecret == null || hintSecret.size != HINT_SECRET_BYTES) return Result.Reject("no_secret")

    // 3. Time window.
    if (now > exp) return Result.Reject("expired")
    if (exp > now + MAX_FUTURE_SECONDS) return Result.Reject("too_far_ahead")

    // 4. Signature, compared in constant time.
    val expected = hmacSha256(hintSecret, sigMessage(nonce, exp)).copyOfRange(0, TOKEN_BYTES)
    if (!MessageDigest.isEqual(expected, sigBytes)) return Result.Reject("bad_sig")

    // 5. Replay, checked before pruning so a clock moved backwards still blocks.
    val seen = LinkedHashMap(seenNonces ?: emptyMap())
    if (seen.containsKey(nonce)) return Result.Reject("replay")

    // 6. Prune expired entries; fail closed when still full.
    seen.entries.removeIf { it.value < now }
    if (seen.size >= SEEN_NONCES_CAP) return Result.Reject("full")

    seen[nonce] = exp
    return Result.Accept(nonce, exp, seen)
  }
}
