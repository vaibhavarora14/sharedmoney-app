package expo.modules.budgetalertstore

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// Same synthetic vectors as supabase/functions/_shared/budget-alert-hint.test.ts.
class BudgetAlertCodecTest {
  private val secret1 = ByteArray(32) { it.toByte() }
  private val nonce1 = "oKGio6SlpqeoqaqrrK2urw"
  private val exp1 = 1798700000L
  private val sig1 = "QpTKgcX7O6Zqt2TKZIRgrQ"
  private val now = exp1 - 3600

  private fun payload(vararg overrides: Pair<String, Any?>): Map<String, Any?> =
    mapOf<String, Any?>("event_type" to "budget_update", "nonce" to nonce1, "exp" to exp1.toString(), "sig" to sig1) + overrides

  private fun reason(result: BudgetAlertCodec.Result) = (result as BudgetAlertCodec.Result.Reject).reason

  private fun urlEncode(bytes: ByteArray) =
    java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

  @Test fun vectorsMatchTheSharedSigner() {
    val sig = BudgetAlertCodec.hmacSha256(secret1, BudgetAlertCodec.sigMessage(nonce1, exp1)).copyOfRange(0, 16)
    assertEquals(sig1, urlEncode(sig))
    val secret2 = ByteArray(32) { 0x5a }
    val sig2 = BudgetAlertCodec.hmacSha256(secret2, BudgetAlertCodec.sigMessage("AAAAAAAAAAAAAAAAAAAAAA", 0)).copyOfRange(0, 16)
    assertEquals("GWKJXKfBCR6Uum0SUB-LCw", urlEncode(sig2))
  }

  @Test fun acceptsAValidHintAndRecordsTheNonce() {
    val result = BudgetAlertCodec.verify(payload(), secret1, emptyMap(), now)
    assertTrue(result is BudgetAlertCodec.Result.Accept)
    assertEquals(mapOf(nonce1 to exp1), (result as BudgetAlertCodec.Result.Accept).seenNonces)
  }

  @Test fun strictBase64UrlTokens() {
    assertArrayEquals(ByteArray(16), BudgetAlertCodec.decodeToken("AAAAAAAAAAAAAAAAAAAAAA"))
    assertNull(BudgetAlertCodec.decodeToken("AAAAAAAAAAAAAAAAAAAAAB")) // non-zero trailing bits
    assertNull(BudgetAlertCodec.decodeToken("AAAAAAAAAAAAAAAAAAAAA")) // short
    assertNull(BudgetAlertCodec.decodeToken("AAAAAAAAAAAAAAAAAAAA+A")) // standard alphabet
    assertNull(BudgetAlertCodec.decodeToken("AAAAAAAAAAAAAAAAAAAA==")) // padding
    assertNull(BudgetAlertCodec.decodeToken(null))
  }

  @Test fun strictHintSecret() {
    val b64 = java.util.Base64.getEncoder().encodeToString(secret1)
    assertArrayEquals(secret1, BudgetAlertCodec.decodeHintSecret(b64))
    assertNull(BudgetAlertCodec.decodeHintSecret(b64.trimEnd('=')))
    assertNull(BudgetAlertCodec.decodeHintSecret(b64.replaceRange(42, 43, "B")))
    assertNull(BudgetAlertCodec.decodeHintSecret(urlEncode(ByteArray(32) { 0xfb.toByte() }) + "="))
  }

  @Test fun strictExp() {
    assertEquals(0L, BudgetAlertCodec.parseStrictExp("0"))
    assertEquals(exp1, BudgetAlertCodec.parseStrictExp(exp1.toString()))
    assertNull(BudgetAlertCodec.parseStrictExp("01"))
    assertNull(BudgetAlertCodec.parseStrictExp("-1"))
    assertNull(BudgetAlertCodec.parseStrictExp("1.0"))
    assertNull(BudgetAlertCodec.parseStrictExp(" 1"))
    assertNull(BudgetAlertCodec.parseStrictExp("9007199254740992"))
    assertNull(BudgetAlertCodec.parseStrictExp(1798700000L))
  }

  @Test fun rejectsEveryFailedStep() {
    assertEquals("malformed", reason(BudgetAlertCodec.verify(payload("event_type" to "expense"), secret1, emptyMap(), now)))
    assertEquals("malformed", reason(BudgetAlertCodec.verify(payload("exp" to "01798700000"), secret1, emptyMap(), now)))
    assertEquals("no_secret", reason(BudgetAlertCodec.verify(payload(), null, emptyMap(), now)))
    assertEquals("expired", reason(BudgetAlertCodec.verify(payload(), secret1, emptyMap(), exp1 + 1)))
    assertEquals("too_far_ahead", reason(BudgetAlertCodec.verify(payload(), secret1, emptyMap(), exp1 - 3721)))
    assertEquals("bad_sig", reason(BudgetAlertCodec.verify(payload(), ByteArray(32) { 0x5a }, emptyMap(), now)))
    assertEquals("replay", reason(BudgetAlertCodec.verify(payload(), secret1, mapOf(nonce1 to 1L), now)))
  }

  @Test fun prunesExpiredNoncesAndFailsClosedWhenFull() {
    val expired = (0 until 512).associate { "old$it" to (now - 1) }
    val pruned = BudgetAlertCodec.verify(payload(), secret1, expired, now)
    assertEquals(mapOf(nonce1 to exp1), (pruned as BudgetAlertCodec.Result.Accept).seenNonces)

    val full = (0 until 512).associate { "live$it" to exp1 }
    assertEquals("full", reason(BudgetAlertCodec.verify(payload(), secret1, full, now)))
  }
}
