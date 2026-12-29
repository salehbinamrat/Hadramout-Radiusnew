import XCTest
import WebKit

final class RunnerTests: XCTestCase {
  @MainActor
  func testIndependentAccountStores() throws {
    guard #available(iOS 17.0, *) else { throw XCTSkip("iOS 17 required") }
    let a = UUID()
    let b = UUID()
    let stores = [a, b, a].map { WKWebsiteDataStore(forIdentifier: $0) }
    XCTAssertEqual(stores.map { $0.identifier }, [a, b, a])
    XCTAssertTrue(stores.allSatisfy { $0.isPersistent })
  }
}
