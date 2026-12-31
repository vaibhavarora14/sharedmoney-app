package expo.modules.budgetalertstore

import android.app.NotificationManager
import android.content.Context
import android.os.Build
import expo.modules.notifications.notifications.model.Notification
import expo.modules.notifications.notifications.model.NotificationContent
import expo.modules.notifications.notifications.model.NotificationRequest
import expo.modules.notifications.notifications.triggers.ChannelAwareTrigger
import expo.modules.notifications.service.NotificationsService
import org.json.JSONObject
import java.util.Date
import java.util.UUID

/**
 * Posts and cancels the local budget notification. Posting goes through
 * expo-notifications so taps reach the app's existing response listeners
 * with `{ event_type, nonce, exp }`, and the request identifier (used as the
 * Android notification tag) carries a budget-only prefix.
 */
object BudgetAlertNotifications {
  const val TAG_PREFIX = "budget_update:"
  const val CHANNEL_ID = "expense_activity"
  const val TITLE = "Budget update"
  const val TEXT = "Open the app to check the latest status."

  fun channelExists(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true
    val manager = context.getSystemService(NotificationManager::class.java) ?: return false
    return manager.getNotificationChannel(CHANNEL_ID) != null
  }

  fun post(context: Context, nonce: String, exp: Long) {
    val body = JSONObject()
      .put("event_type", BudgetAlertCodec.EVENT_TYPE)
      .put("nonce", nonce)
      .put("exp", exp.toString())
    val content = NotificationContent.Builder()
      .setTitle(TITLE)
      .setText(TEXT)
      .setBody(body)
      .build()
    val request = NotificationRequest(TAG_PREFIX + UUID.randomUUID().toString(), content, ChannelAwareTrigger(CHANNEL_ID))
    NotificationsService.receive(context, Notification(request, Date()))
  }

  /** Cancels budget notifications only; expense notifications stay. */
  fun cancelAll(context: Context) {
    try {
      val manager = context.getSystemService(NotificationManager::class.java) ?: return
      for (active in manager.activeNotifications) {
        val tag = active.tag ?: continue
        if (tag.startsWith(TAG_PREFIX)) manager.cancel(tag, active.id)
      }
    } catch (_: Throwable) {
      // Nothing else to do; the hint secret is already gone.
    }
  }
}
