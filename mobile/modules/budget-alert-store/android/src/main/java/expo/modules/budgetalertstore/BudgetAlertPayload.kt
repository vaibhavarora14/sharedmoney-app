package expo.modules.budgetalertstore

import org.json.JSONObject

/**
 * Sorts an incoming FCM data map into expense traffic (delegated unchanged)
 * or budget traffic (verified, then posted or dropped).
 *
 * Expo's push service may carry the sender's `data` as a JSON string in
 * `data["body"]`, or the fields may arrive at the top level. Both places are
 * checked. A non-empty `body` that is not a JSON object is unparseable and is
 * treated as budget traffic, so it is dropped rather than shown.
 */
object BudgetAlertPayload {
  private val BUDGET_KEYS = listOf("nonce", "sig", "exp")

  sealed class Kind {
    object NotBudget : Kind()
    object Unparseable : Kind()
    data class Budget(val fields: Map<String, Any?>) : Kind()
  }

  fun hasBudgetField(fields: Map<String, Any?>): Boolean =
    fields["event_type"] == BudgetAlertCodec.EVENT_TYPE || BUDGET_KEYS.any { fields.containsKey(it) }

  fun classify(data: Map<String, String>): Kind {
    val body = data["body"]
    var bodyFields: Map<String, Any?>? = null
    if (!body.isNullOrBlank()) {
      bodyFields = parseObject(body) ?: return Kind.Unparseable
    }
    if (bodyFields != null && hasBudgetField(bodyFields)) return Kind.Budget(bodyFields)
    if (hasBudgetField(data)) return Kind.Budget(data)
    return Kind.NotBudget
  }

  private fun parseObject(text: String): Map<String, Any?>? {
    return try {
      val trimmed = text.trim()
      if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null
      val json = JSONObject(trimmed)
      val out = LinkedHashMap<String, Any?>()
      val keys = json.keys()
      while (keys.hasNext()) {
        val key = keys.next()
        val value = json.get(key)
        out[key] = if (value == JSONObject.NULL) null else value
      }
      out
    } catch (_: Throwable) {
      null
    }
  }
}
