import Foundation

/// The only reader and writer of the two backup-excluded budget alert files
/// (#828) on iOS. Same behavior as the Android `BudgetAlertFiles`.
///
/// Files live in `Library/Application Support/budget-alerts/`, excluded from
/// backup and protected until first unlock. Every operation runs under one
/// lock, and every write goes to a temp file that is fsynced and renamed.
final class BudgetAlertFiles {
  static let identityFile = "budget-alert-identity.json"
  static let verificationFile = "budget-alert-verification.json"
  static let epochKey = "local_session_epoch"
  static let seenNoncesCap = 512
  private static let lock = NSLock()

  enum Status: String {
    case ok
    case missing
    case unreadable
  }

  struct Verification {
    let status: Status
    let hintSecret: String?
    let seenNonces: [String: Int64]
    let epoch: Int64
  }

  private let directory: URL

  init(directory: URL) {
    self.directory = directory
  }

  static func defaultDirectory() -> URL {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    return base.appendingPathComponent("budget-alerts", isDirectory: true)
  }

  private func locked<T>(_ body: () -> T) -> T {
    BudgetAlertFiles.lock.lock()
    defer { BudgetAlertFiles.lock.unlock() }
    return body()
  }

  // MARK: - Raw file access

  private func url(_ name: String) -> URL {
    directory.appendingPathComponent(name, isDirectory: false)
  }

  private func excludeFromBackup(_ target: URL) {
    var copy = target
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? copy.setResourceValues(values)
  }

  private func ensureDirectory() -> Bool {
    let manager = FileManager.default
    if !manager.fileExists(atPath: directory.path) {
      do {
        try manager.createDirectory(
          at: directory,
          withIntermediateDirectories: true,
          attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
        )
      } catch {
        return false
      }
    }
    excludeFromBackup(directory)
    return true
  }

  private func readText(_ name: String) -> (Status, String?) {
    let target = url(name)
    guard FileManager.default.fileExists(atPath: target.path) else { return (.missing, nil) }
    guard let data = try? Data(contentsOf: target), let text = String(data: data, encoding: .utf8) else {
      return (.unreadable, nil)
    }
    return (.ok, text)
  }

  private func writeAtomic(_ name: String, _ text: String) -> Bool {
    guard ensureDirectory() else { return false }
    let target = url(name)
    let temp = url(name + ".tmp")
    let bytes = Array(text.utf8)
    let fd = open(temp.path, O_WRONLY | O_CREAT | O_TRUNC, 0o600)
    if fd < 0 { return false }
    var ok = bytes.withUnsafeBytes { buffer -> Bool in
      var offset = 0
      while offset < buffer.count {
        let written = write(fd, buffer.baseAddress!.advanced(by: offset), buffer.count - offset)
        if written <= 0 { return false }
        offset += written
      }
      return true
    }
    if ok && fsync(fd) != 0 { ok = false }
    close(fd)
    if ok {
      try? FileManager.default.setAttributes(
        [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
        ofItemAtPath: temp.path
      )
      ok = rename(temp.path, target.path) == 0
    }
    if !ok {
      unlink(temp.path)
      return false
    }
    excludeFromBackup(target)
    return true
  }

  private func parseObject(_ text: String?) -> [String: Any]? {
    guard let text = text, let data = text.data(using: .utf8) else { return nil }
    return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
  }

  private func serialize(_ object: [String: Any]) -> String? {
    guard let data = try? JSONSerialization.data(withJSONObject: object) else { return nil }
    return String(data: data, encoding: .utf8)
  }

  private static func integer(_ value: Any?) -> Int64? {
    guard let number = value as? NSNumber else { return nil }
    if CFGetTypeID(number) == CFBooleanGetTypeID() { return nil }
    return Int64(exactly: number.doubleValue)
  }

  // MARK: - Locked helpers

  private func identityEpoch() -> Int64 {
    guard let json = parseObject(readText(BudgetAlertFiles.identityFile).1) else { return 0 }
    return max(BudgetAlertFiles.integer(json[BudgetAlertFiles.epochKey]) ?? 0, 0)
  }

  private func readVerificationLocked() -> Verification {
    let (status, text) = readText(BudgetAlertFiles.verificationFile)
    if status == .missing { return Verification(status: .missing, hintSecret: nil, seenNonces: [:], epoch: 0) }
    let unreadable = Verification(status: .unreadable, hintSecret: nil, seenNonces: [:], epoch: 0)
    guard let json = parseObject(text) else { return unreadable }
    let epoch = max(BudgetAlertFiles.integer(json["epoch"]) ?? 0, 0)
    var secret: String?
    if let raw = json["hint_secret"], !(raw is NSNull) {
      guard let value = raw as? String, BudgetAlertFiles.isValidSecret(value) else { return unreadable }
      secret = value
    }
    guard let nonces = json["seen_nonces"] as? [String: Any] else { return unreadable }
    var seen: [String: Int64] = [:]
    for (key, value) in nonces {
      guard let exp = BudgetAlertFiles.integer(value) else { return unreadable }
      seen[key] = exp
    }
    return Verification(status: .ok, hintSecret: secret, seenNonces: seen, epoch: epoch)
  }

  private func writeVerificationLocked(_ secret: String?, _ seen: [String: Int64], _ epoch: Int64) -> Bool {
    let object: [String: Any] = [
      "v": 1,
      "epoch": epoch,
      "hint_secret": secret ?? NSNull(),
      "seen_nonces": seen,
    ]
    guard let text = serialize(object) else { return false }
    return writeAtomic(BudgetAlertFiles.verificationFile, text)
  }

  private func currentEpochLocked() -> Int64 {
    max(identityEpoch(), readVerificationLocked().epoch)
  }

  /// Strict standard base64 (one `=`) of exactly 32 bytes.
  static func isValidSecret(_ value: String) -> Bool {
    guard value.count == 44, value.hasSuffix("="), !value.dropLast().contains("=") else { return false }
    guard let data = Data(base64Encoded: value), data.count == 32 else { return false }
    return data.base64EncodedString() == value
  }

  // MARK: - Public operations

  func readIdentity() -> (Status, String?) {
    locked {
      let (status, text) = readText(BudgetAlertFiles.identityFile)
      if status == .ok && parseObject(text) == nil { return (.unreadable, nil) }
      return (status, text)
    }
  }

  func writeIdentity(_ json: String) -> Bool {
    locked {
      guard var incoming = parseObject(json) else { return false }
      let incomingEpoch = max(BudgetAlertFiles.integer(incoming[BudgetAlertFiles.epochKey]) ?? 0, 0)
      incoming[BudgetAlertFiles.epochKey] = max(currentEpochLocked(), incomingEpoch)
      guard let text = serialize(incoming) else { return false }
      return writeAtomic(BudgetAlertFiles.identityFile, text)
    }
  }

  func currentEpoch() -> Int64 {
    locked { currentEpochLocked() }
  }

  func wipe() -> Int64 {
    locked {
      let next = currentEpochLocked() + 1
      if !writeVerificationLocked(nil, [:], next) {
        unlink(url(BudgetAlertFiles.verificationFile).path)
      }
      var identity = parseObject(readText(BudgetAlertFiles.identityFile).1) ?? [:]
      identity[BudgetAlertFiles.epochKey] = next
      if let text = serialize(identity) {
        _ = writeAtomic(BudgetAlertFiles.identityFile, text)
      }
      return next
    }
  }

  func writeHintSecret(_ secret: String, expectedEpoch: Int64) -> Bool {
    locked {
      guard BudgetAlertFiles.isValidSecret(secret) else { return false }
      let epoch = currentEpochLocked()
      guard epoch == expectedEpoch else { return false }
      let current = readVerificationLocked()
      let seen = (current.status == .ok && current.hintSecret == secret) ? current.seenNonces : [:]
      return writeVerificationLocked(secret, seen, epoch)
    }
  }

  func hasHintSecret() -> Bool {
    locked {
      let current = readVerificationLocked()
      return current.status == .ok && current.hintSecret != nil
    }
  }

  func readVerification() -> Verification {
    locked { readVerificationLocked() }
  }

  /// Records a nonce accepted by the shared verifier. Re-checks the secret,
  /// replay and the cap under the lock.
  func recordNonce(secret: String, nonce: String, exp: Int64, now: Int64) -> String {
    locked {
      let current = readVerificationLocked()
      if current.status == .unreadable { return "error" }
      guard let stored = current.hintSecret, stored == secret else { return "changed" }
      if current.seenNonces[nonce] != nil { return "replay" }
      var seen = current.seenNonces.filter { $0.value >= now }
      if seen.count >= BudgetAlertFiles.seenNoncesCap { return "full" }
      seen[nonce] = exp
      return writeVerificationLocked(stored, seen, current.epoch) ? "ok" : "error"
    }
  }
}
