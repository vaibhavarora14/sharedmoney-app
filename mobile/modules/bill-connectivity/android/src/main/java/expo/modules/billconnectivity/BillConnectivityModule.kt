package expo.modules.billconnectivity

import android.net.ConnectivityManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class BillConnectivityModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("BillConnectivity")

    Function("isDisconnected") {
      val manager = appContext.reactContext?.getSystemService(ConnectivityManager::class.java)
      try {
        // A blocked default can look absent. Veto offline if any network is
        // tracked, or a default appeared while taking this one-shot snapshot.
        @Suppress("DEPRECATION")
        manager != null && manager.activeNetwork == null &&
          manager.allNetworks.isEmpty() && manager.activeNetwork == null
      } catch (_: SecurityException) {
        false
      }
    }
  }
}
