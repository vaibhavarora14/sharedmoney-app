import ExpoModulesCore
import UserNotifications

/// JS access to the budget alert files (#828). Every function is synchronous
/// so callers finish a wipe before awaiting anything.
public class BudgetAlertStoreModule: Module {
  static let identifierPrefix = "budget_update:"
  static let eventType = "budget_update"

  private lazy var files = BudgetAlertFiles(directory: BudgetAlertFiles.defaultDirectory())

  public func definition() -> ModuleDefinition {
    Name("BudgetAlertStore")

    Function("readIdentity") { () -> [String: Any?] in
      let (status, json) = self.files.readIdentity()
      return ["status": status.rawValue, "json": json]
    }

    Function("writeIdentity") { (json: String) -> Bool in
      self.files.writeIdentity(json)
    }

    Function("currentEpoch") { () -> Double in
      Double(self.files.currentEpoch())
    }

    Function("wipe") { () -> Double in
      let epoch = self.files.wipe()
      BudgetAlertStoreModule.cancelBudgetNotifications()
      return Double(epoch)
    }

    Function("writeHintSecret") { (secret: String, expectedEpoch: Double) -> Bool in
      self.files.writeHintSecret(secret, expectedEpoch: Int64(expectedEpoch))
    }

    Function("hasHintSecret") { () -> Bool in
      self.files.hasHintSecret()
    }

    Function("readVerification") { () -> [String: Any?] in
      let current = self.files.readVerification()
      return [
        "status": current.status.rawValue,
        "hintSecret": current.hintSecret,
        "seenNonces": current.seenNonces.mapValues { Double($0) },
      ]
    }

    Function("recordNonce") { (secret: String, nonce: String, exp: Double, now: Double) -> String in
      self.files.recordNonce(secret: secret, nonce: nonce, exp: Int64(exp), now: Int64(now))
    }

    Function("cancelBudgetNotifications") {
      BudgetAlertStoreModule.cancelBudgetNotifications()
    }
  }

  static func isBudgetNotification(identifier: String, userInfo: [AnyHashable: Any]) -> Bool {
    if identifier.hasPrefix(identifierPrefix) { return true }
    if userInfo["event_type"] as? String == eventType { return true }
    if let body = userInfo["body"] as? [String: Any], body["event_type"] as? String == eventType { return true }
    return false
  }

  /// Removes delivered and pending budget notifications only; expense
  /// notifications stay.
  static func cancelBudgetNotifications() {
    let center = UNUserNotificationCenter.current()
    center.getDeliveredNotifications { delivered in
      let ids = delivered
        .filter { isBudgetNotification(identifier: $0.request.identifier, userInfo: $0.request.content.userInfo) }
        .map { $0.request.identifier }
      if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
    }
    center.getPendingNotificationRequests { pending in
      let ids = pending
        .filter { isBudgetNotification(identifier: $0.identifier, userInfo: $0.content.userInfo) }
        .map { $0.identifier }
      if !ids.isEmpty { center.removePendingNotificationRequests(withIdentifiers: ids) }
    }
  }
}
