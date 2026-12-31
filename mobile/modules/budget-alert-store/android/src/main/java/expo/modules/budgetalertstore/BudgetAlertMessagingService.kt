package expo.modules.budgetalertstore

import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.service.ExpoFirebaseMessagingService

/**
 * Replaces expo-notifications' messaging service in the app manifest (see
 * plugins/withBudgetAlerts.js). Messages without any budget field go to the
 * parent unchanged. Budget-shaped, partly budget-shaped or unparseable
 * messages are verified here and either posted as the generic budget
 * notification or dropped silently.
 */
open class BudgetAlertMessagingService : ExpoFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    val kind = try {
      BudgetAlertPayload.classify(remoteMessage.data)
    } catch (_: Throwable) {
      BudgetAlertPayload.Kind.Unparseable
    }
    when (kind) {
      is BudgetAlertPayload.Kind.NotBudget -> super.onMessageReceived(remoteMessage)
      is BudgetAlertPayload.Kind.Unparseable -> Unit
      is BudgetAlertPayload.Kind.Budget -> handleBudget(kind.fields)
    }
  }

  private fun handleBudget(fields: Map<String, Any?>) {
    try {
      val files = BudgetAlertFiles(noBackupFilesDir)
      val now = System.currentTimeMillis() / 1000
      val result = files.verifyAndRecord(fields, now)
      if (result !is BudgetAlertCodec.Result.Accept) return
      if (!BudgetAlertNotifications.channelExists(this)) return
      // Re-check right before posting so a sign-out in between wins.
      if (!files.hasHintSecret()) return
      BudgetAlertNotifications.post(this, result.nonce, result.exp)
    } catch (_: Throwable) {
      // Drop silently.
    }
  }
}
