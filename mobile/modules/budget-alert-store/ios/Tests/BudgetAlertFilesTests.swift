import XCTest
@testable import BudgetAlertStore

final class BudgetAlertFilesTests: XCTestCase {
  private var directory: URL!
  private let secretA = Data((0..<32).map { UInt8($0) }).base64EncodedString()
  private let secretB = Data(repeating: 0x5a, count: 32).base64EncodedString()

  override func setUp() {
    super.setUp()
    directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
  }

  override func tearDown() {
    try? FileManager.default.removeItem(at: directory)
    super.tearDown()
  }

  private func files() -> BudgetAlertFiles { BudgetAlertFiles(directory: directory) }

  func testMissingFilesMeanNoSecret() {
    let files = files()
    XCTAssertEqual(files.readIdentity().0, .missing)
    XCTAssertFalse(files.hasHintSecret())
    XCTAssertEqual(files.currentEpoch(), 0)
  }

  func testWipeClearsSecretAndIncrementsEpoch() {
    let files = files()
    XCTAssertTrue(files.writeHintSecret(secretA, expectedEpoch: 0))
    XCTAssertTrue(files.hasHintSecret())
    XCTAssertEqual(files.wipe(), 1)
    XCTAssertFalse(files.hasHintSecret())
    XCTAssertEqual(files.wipe(), 2)
  }

  func testStaleEpochNeverWritesSecret() {
    let files = files()
    let captured = files.currentEpoch()
    _ = files.wipe()
    XCTAssertFalse(files.writeHintSecret(secretA, expectedEpoch: captured))
    XCTAssertFalse(files.hasHintSecret())
  }

  func testIdentityWritesNeverMoveEpochBackwards() throws {
    let files = files()
    _ = files.wipe()
    _ = files.wipe()
    XCTAssertTrue(files.writeIdentity("{\"installation_id\":\"i\",\"local_session_epoch\":0}"))
    let json = try XCTUnwrap(files.readIdentity().1)
    let object = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
    XCTAssertEqual(object["local_session_epoch"] as? Int, 2)
  }

  func testUnreadableVerificationFailsClosed() throws {
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    try Data("{broken".utf8).write(to: directory.appendingPathComponent(BudgetAlertFiles.verificationFile))
    let files = files()
    XCTAssertFalse(files.hasHintSecret())
    XCTAssertEqual(files.readVerification().status, .unreadable)
    XCTAssertEqual(files.recordNonce(secret: secretA, nonce: "n", exp: 1010, now: 1000), "error")
  }

  func testRecordNonceRechecksSecretReplayAndCap() {
    let files = files()
    XCTAssertEqual(files.recordNonce(secret: secretA, nonce: "n", exp: 1010, now: 1000), "changed")
    XCTAssertTrue(files.writeHintSecret(secretA, expectedEpoch: 0))
    XCTAssertEqual(files.recordNonce(secret: secretB, nonce: "n", exp: 1010, now: 1000), "changed")
    XCTAssertEqual(files.recordNonce(secret: secretA, nonce: "n", exp: 1010, now: 1000), "ok")
    XCTAssertEqual(files.recordNonce(secret: secretA, nonce: "n", exp: 1010, now: 1000), "replay")
    for i in 1..<512 {
      XCTAssertEqual(files.recordNonce(secret: secretA, nonce: "n\(i)", exp: 1010, now: 1000), "ok")
    }
    XCTAssertEqual(files.recordNonce(secret: secretA, nonce: "next", exp: 1010, now: 1000), "full")
    XCTAssertEqual(files.recordNonce(secret: secretA, nonce: "next", exp: 1100, now: 1011), "ok")
  }

  func testFilesAreExcludedFromBackup() throws {
    let files = files()
    XCTAssertTrue(files.writeHintSecret(secretA, expectedEpoch: 0))
    let values = try directory.resourceValues(forKeys: [.isExcludedFromBackupKey])
    XCTAssertEqual(values.isExcludedFromBackup, true)
    let fileValues = try directory.appendingPathComponent(BudgetAlertFiles.verificationFile)
      .resourceValues(forKeys: [.isExcludedFromBackupKey])
    XCTAssertEqual(fileValues.isExcludedFromBackup, true)
  }

  func testSecretMustBeStrictBase64Of32Bytes() {
    XCTAssertTrue(BudgetAlertFiles.isValidSecret(secretA))
    XCTAssertFalse(BudgetAlertFiles.isValidSecret(String(secretA.dropLast())))
    XCTAssertFalse(BudgetAlertFiles.isValidSecret(Data(count: 31).base64EncodedString()))
    XCTAssertFalse(files().writeHintSecret("not-a-secret", expectedEpoch: 0))
  }

  func testBudgetNotificationMatching() {
    XCTAssertTrue(BudgetAlertStoreModule.isBudgetNotification(identifier: "budget_update:x", userInfo: [:]))
    XCTAssertTrue(BudgetAlertStoreModule.isBudgetNotification(identifier: "a", userInfo: ["event_type": "budget_update"]))
    XCTAssertTrue(BudgetAlertStoreModule.isBudgetNotification(identifier: "a", userInfo: ["body": ["event_type": "budget_update"]]))
    XCTAssertFalse(BudgetAlertStoreModule.isBudgetNotification(identifier: "a", userInfo: ["body": ["route": "notification-detail"]]))
  }
}
