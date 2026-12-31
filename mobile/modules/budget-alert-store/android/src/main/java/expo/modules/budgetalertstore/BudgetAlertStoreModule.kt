package expo.modules.budgetalertstore

import android.content.Context
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * JS access to the budget alert files (#828). Every function is synchronous
 * so callers finish a wipe before awaiting anything.
 */
class BudgetAlertStoreModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private val files: BudgetAlertFiles
    get() = BudgetAlertFiles(context.noBackupFilesDir)

  override fun definition() = ModuleDefinition {
    Name("BudgetAlertStore")

    Function("readIdentity") {
      val read = files.readIdentity()
      mapOf("status" to read.status.name.lowercase(), "json" to read.json)
    }

    Function("writeIdentity") { json: String ->
      files.writeIdentity(json)
    }

    Function("currentEpoch") {
      files.currentEpoch().toDouble()
    }

    Function("wipe") {
      val epoch = files.wipe()
      BudgetAlertNotifications.cancelAll(context)
      epoch.toDouble()
    }

    Function("writeHintSecret") { secret: String, expectedEpoch: Double ->
      files.writeHintSecret(secret, expectedEpoch.toLong())
    }

    Function("hasHintSecret") {
      files.hasHintSecret()
    }

    Function("readVerification") {
      val current = files.readVerification()
      mapOf(
        "status" to current.status.name.lowercase(),
        "hintSecret" to current.hintSecret,
        "seenNonces" to current.seenNonces.mapValues { it.value.toDouble() },
      )
    }

    Function("recordNonce") { secret: String, nonce: String, exp: Double, now: Double ->
      files.recordNonce(secret, nonce, exp.toLong(), now.toLong())
    }

    Function("cancelBudgetNotifications") {
      BudgetAlertNotifications.cancelAll(context)
    }
  }
}
