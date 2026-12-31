package expo.modules.budgetalertstore

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class BudgetAlertFilesTest {
  @get:Rule val temp = TemporaryFolder()

  private val secretA = java.util.Base64.getEncoder().encodeToString(ByteArray(32) { it.toByte() })
  private val secretB = java.util.Base64.getEncoder().encodeToString(ByteArray(32) { 0x5a })

  private fun files() = BudgetAlertFiles(temp.root)

  @Test fun missingFilesMeanNoSecret() {
    val files = files()
    assertEquals(BudgetAlertFiles.Status.MISSING, files.readIdentity().status)
    assertFalse(files.hasHintSecret())
    assertEquals(0L, files.currentEpoch())
  }

  @Test fun wipeClearsTheSecretAndIncrementsTheEpoch() {
    val files = files()
    assertTrue(files.writeHintSecret(secretA, 0))
    assertTrue(files.hasHintSecret())
    assertEquals(1L, files.wipe())
    assertFalse(files.hasHintSecret())
    assertEquals(1L, files.currentEpoch())
    assertEquals(2L, files.wipe())
  }

  @Test fun staleEpochNeverWritesTheSecret() {
    val files = files()
    val captured = files.currentEpoch()
    files.wipe()
    assertFalse(files.writeHintSecret(secretA, captured))
    assertFalse(files.hasHintSecret())
  }

  @Test fun identityWritesNeverMoveTheEpochBackwards() {
    val files = files()
    files.wipe()
    files.wipe()
    assertTrue(files.writeIdentity("""{"installation_id":"i","local_session_epoch":0}"""))
    assertEquals(2L, JSONObject(files.readIdentity().json!!).getLong("local_session_epoch"))
    assertFalse(files.writeIdentity("not json"))
  }

  @Test fun unreadableVerificationFailsClosed() {
    val files = files()
    File(temp.root, BudgetAlertFiles.VERIFICATION_FILE).writeText("{broken")
    assertFalse(files.hasHintSecret())
    val now = 1798696400L
    val fields = mapOf<String, Any?>("event_type" to "budget_update", "nonce" to "oKGio6SlpqeoqaqrrK2urw", "exp" to "1798700000", "sig" to "QpTKgcX7O6Zqt2TKZIRgrQ")
    assertEquals("error", (files.verifyAndRecord(fields, now) as BudgetAlertCodec.Result.Reject).reason)
    assertEquals("error", files.recordNonce(secretA, "n", now + 10, now))
  }

  @Test fun unreadableIdentityIsReported() {
    File(temp.root, BudgetAlertFiles.IDENTITY_FILE).writeText("{broken")
    assertEquals(BudgetAlertFiles.Status.UNREADABLE, files().readIdentity().status)
  }

  @Test fun verifyAndRecordBlocksReplay() {
    val files = files()
    assertTrue(files.writeHintSecret(secretA, 0))
    val now = 1798696400L
    val fields = mapOf<String, Any?>("event_type" to "budget_update", "nonce" to "oKGio6SlpqeoqaqrrK2urw", "exp" to "1798700000", "sig" to "QpTKgcX7O6Zqt2TKZIRgrQ")
    assertTrue(files.verifyAndRecord(fields, now) is BudgetAlertCodec.Result.Accept)
    assertEquals("replay", (files.verifyAndRecord(fields, now) as BudgetAlertCodec.Result.Reject).reason)
  }

  @Test fun recordNonceRechecksSecretReplayAndCap() {
    val files = files()
    val now = 1000L
    assertEquals("changed", files.recordNonce(secretA, "n", now + 10, now))
    assertTrue(files.writeHintSecret(secretA, 0))
    assertEquals("changed", files.recordNonce(secretB, "n", now + 10, now))
    assertEquals("ok", files.recordNonce(secretA, "n", now + 10, now))
    assertEquals("replay", files.recordNonce(secretA, "n", now + 10, now))
    for (i in 1 until 512) assertEquals("ok", files.recordNonce(secretA, "n$i", now + 10, now))
    assertEquals("full", files.recordNonce(secretA, "next", now + 10, now))
    // Once the live entries expire they are pruned and room returns.
    assertEquals("ok", files.recordNonce(secretA, "next", now + 100, now + 11))
  }

  @Test fun sameSecretKeepsSeenNoncesNewSecretClearsThem() {
    val files = files()
    assertTrue(files.writeHintSecret(secretA, 0))
    assertEquals("ok", files.recordNonce(secretA, "n", 2000, 1000))
    assertTrue(files.writeHintSecret(secretA, 0))
    assertEquals("replay", files.recordNonce(secretA, "n", 2000, 1000))
    assertTrue(files.writeHintSecret(secretB, 0))
    assertEquals("ok", files.recordNonce(secretB, "n", 2000, 1000))
  }

  @Test fun writesLeaveNoTempFiles() {
    val files = files()
    files.writeHintSecret(secretA, 0)
    files.writeIdentity("{}")
    assertFalse(File(temp.root, BudgetAlertFiles.VERIFICATION_FILE + ".tmp").exists())
    assertFalse(File(temp.root, BudgetAlertFiles.IDENTITY_FILE + ".tmp").exists())
  }
}
