package expo.modules.budgetalertstore

import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream

/**
 * The only reader and writer of the two backup-excluded budget alert files
 * (#828). Every operation runs under one process-wide lock, and every write
 * goes to a temp file that is fsynced and then renamed over the target.
 *
 * - Identity file: JSON owned by the app layer, except `local_session_epoch`,
 *   which only ever increases and is maintained here.
 * - Verification file: `{ v, epoch, hint_secret, seen_nonces }`. A missing
 *   file means no secret. An unreadable file rejects every alert.
 */
class BudgetAlertFiles(private val dir: File) {
  companion object {
    const val IDENTITY_FILE = "budget-alert-identity.json"
    const val VERIFICATION_FILE = "budget-alert-verification.json"
    const val EPOCH_KEY = "local_session_epoch"
    private val LOCK = Any()
  }

  enum class Status { OK, MISSING, UNREADABLE }

  data class IdentityRead(val status: Status, val json: String?)

  data class Verification(val status: Status, val hintSecret: String?, val seenNonces: Map<String, Long>, val epoch: Long)

  private fun readText(name: String): IdentityRead {
    val file = File(dir, name)
    if (!file.exists()) return IdentityRead(Status.MISSING, null)
    return try {
      IdentityRead(Status.OK, file.readText(Charsets.UTF_8))
    } catch (_: Throwable) {
      IdentityRead(Status.UNREADABLE, null)
    }
  }

  private fun writeAtomic(name: String, text: String): Boolean {
    val target = File(dir, name)
    val temp = File(dir, "$name.tmp")
    return try {
      if (!dir.exists()) dir.mkdirs()
      FileOutputStream(temp).use { out ->
        out.write(text.toByteArray(Charsets.UTF_8))
        out.flush()
        out.fd.sync()
      }
      if (!temp.renameTo(target)) {
        temp.delete()
        false
      } else {
        true
      }
    } catch (_: Throwable) {
      temp.delete()
      false
    }
  }

  private fun parseObject(text: String?): JSONObject? = try {
    if (text == null) null else JSONObject(text)
  } catch (_: Throwable) {
    null
  }

  private fun identityEpoch(): Long {
    val read = readText(IDENTITY_FILE)
    val json = parseObject(read.json) ?: return 0
    return json.optLong(EPOCH_KEY, 0).coerceAtLeast(0)
  }

  private fun readVerificationLocked(): Verification {
    val read = readText(VERIFICATION_FILE)
    if (read.status == Status.MISSING) return Verification(Status.MISSING, null, emptyMap(), 0)
    val json = parseObject(read.json) ?: return Verification(Status.UNREADABLE, null, emptyMap(), 0)
    return try {
      val epoch = json.optLong("epoch", 0).coerceAtLeast(0)
      val secret = if (json.isNull("hint_secret")) {
        null
      } else {
        val value = json.get("hint_secret")
        if (BudgetAlertCodec.decodeHintSecret(value) == null) {
          return Verification(Status.UNREADABLE, null, emptyMap(), epoch)
        }
        value as String
      }
      val seen = LinkedHashMap<String, Long>()
      val nonces = json.optJSONObject("seen_nonces")
        ?: return Verification(Status.UNREADABLE, null, emptyMap(), epoch)
      val keys = nonces.keys()
      while (keys.hasNext()) {
        val key = keys.next()
        val value = nonces.get(key)
        if (value !is Number) return Verification(Status.UNREADABLE, null, emptyMap(), epoch)
        val asLong = value.toLong()
        if (asLong.toDouble() != value.toDouble()) return Verification(Status.UNREADABLE, null, emptyMap(), epoch)
        seen[key] = asLong
      }
      Verification(Status.OK, secret, seen, epoch)
    } catch (_: Throwable) {
      Verification(Status.UNREADABLE, null, emptyMap(), 0)
    }
  }

  private fun writeVerificationLocked(secret: String?, seen: Map<String, Long>, epoch: Long): Boolean {
    val nonces = JSONObject()
    for ((key, value) in seen) nonces.put(key, value)
    val json = JSONObject()
      .put("v", 1)
      .put("epoch", epoch)
      .put("hint_secret", secret ?: JSONObject.NULL)
      .put("seen_nonces", nonces)
    return writeAtomic(VERIFICATION_FILE, json.toString())
  }

  private fun currentEpochLocked(): Long = maxOf(identityEpoch(), readVerificationLocked().epoch)

  fun readIdentity(): IdentityRead = synchronized(LOCK) {
    val read = readText(IDENTITY_FILE)
    if (read.status == Status.OK && parseObject(read.json) == null) IdentityRead(Status.UNREADABLE, null) else read
  }

  /** Saves the app's identity JSON, never letting the epoch move backwards. */
  fun writeIdentity(json: String): Boolean = synchronized(LOCK) {
    val incoming = parseObject(json) ?: return false
    val epoch = maxOf(currentEpochLocked(), incoming.optLong(EPOCH_KEY, 0).coerceAtLeast(0))
    incoming.put(EPOCH_KEY, epoch)
    writeAtomic(IDENTITY_FILE, incoming.toString())
  }

  fun currentEpoch(): Long = synchronized(LOCK) { currentEpochLocked() }

  /**
   * Clears `hint_secret` and `seen_nonces` and increments the epoch. If the
   * verification file cannot be rewritten it is deleted, which also leaves
   * no secret. Returns the new epoch.
   */
  fun wipe(): Long = synchronized(LOCK) {
    val next = currentEpochLocked() + 1
    if (!writeVerificationLocked(null, emptyMap(), next)) {
      File(dir, VERIFICATION_FILE).delete()
    }
    val identity = parseObject(readText(IDENTITY_FILE).json) ?: JSONObject()
    identity.put(EPOCH_KEY, next)
    writeAtomic(IDENTITY_FILE, identity.toString())
    next
  }

  /** Writes a bind's secret only while the epoch captured at bind time is current. */
  fun writeHintSecret(secret: String, expectedEpoch: Long): Boolean = synchronized(LOCK) {
    if (BudgetAlertCodec.decodeHintSecret(secret) == null) return false
    val epoch = currentEpochLocked()
    if (epoch != expectedEpoch) return false
    val current = readVerificationLocked()
    val seen = if (current.status == Status.OK && current.hintSecret == secret) current.seenNonces else emptyMap()
    writeVerificationLocked(secret, seen, epoch)
  }

  fun hasHintSecret(): Boolean = synchronized(LOCK) {
    val current = readVerificationLocked()
    current.status == Status.OK && current.hintSecret != null
  }

  fun readVerification(): Verification = synchronized(LOCK) { readVerificationLocked() }

  /**
   * Records an accepted nonce for a caller that verified outside this class.
   * Re-checks the secret, replay and the cap under the lock.
   */
  fun recordNonce(secret: String, nonce: String, exp: Long, now: Long): String = synchronized(LOCK) {
    val current = readVerificationLocked()
    if (current.status == Status.UNREADABLE) return "error"
    if (current.hintSecret == null || current.hintSecret != secret) return "changed"
    if (current.seenNonces.containsKey(nonce)) return "replay"
    val seen = LinkedHashMap(current.seenNonces)
    seen.entries.removeIf { it.value < now }
    if (seen.size >= BudgetAlertCodec.SEEN_NONCES_CAP) return "full"
    seen[nonce] = exp
    if (writeVerificationLocked(secret, seen, current.epoch)) "ok" else "error"
  }

  /** Full remote verification and nonce recording in one critical section. */
  fun verifyAndRecord(fields: Map<String, Any?>, now: Long): BudgetAlertCodec.Result = synchronized(LOCK) {
    val current = readVerificationLocked()
    if (current.status == Status.UNREADABLE) return BudgetAlertCodec.Result.Reject("error")
    val secret = BudgetAlertCodec.decodeHintSecret(current.hintSecret)
    val result = BudgetAlertCodec.verify(fields, secret, current.seenNonces, now)
    if (result is BudgetAlertCodec.Result.Accept) {
      if (!writeVerificationLocked(current.hintSecret, result.seenNonces, current.epoch)) {
        return BudgetAlertCodec.Result.Reject("error")
      }
    }
    result
  }
}
