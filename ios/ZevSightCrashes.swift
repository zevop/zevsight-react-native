import Foundation
#if canImport(KSCrashRecording)
import KSCrashRecording
#else
import KSCrash
#endif

/// Native crashes on iOS, recorded by KSCrash: signals, Mach exceptions,
/// NSExceptions and C++ exceptions. Installed when the app starts, before
/// any JS runs. The JS side reads the reports on the next launch, sends
/// them, and deletes them here.
enum ZevSightCrashes {
  private static let lock = NSLock()
  private static var installed = false
  private static let scopeKey = "zevsight"

  static func install() {
    lock.lock()
    defer { lock.unlock() }
    if installed { return }
    installed = true
    let config = KSCrashConfiguration()
    config.monitors = [.machException, .signal, .cppException, .nsException, .system, .applicationState, .userInfo]
    config.reportStoreConfiguration.maxReportCount = 10
    do {
      try KSCrash.shared.install(with: config)
    } catch {
      NSLog("[zevsight] native crash capture is off: %@", error.localizedDescription)
    }
  }

  /// Reports from earlier launches, as [{id, report}] with the report as JSON.
  static func take() -> [[String: String]] {
    guard let store = KSCrash.shared.reportStore else { return [] }
    var out: [[String: String]] = []
    for number in store.reportIDs {
      let id = number.int64Value
      guard
        let report = store.report(for: id),
        JSONSerialization.isValidJSONObject(report.value),
        let data = try? JSONSerialization.data(withJSONObject: report.value),
        let json = String(data: data, encoding: .utf8)
      else {
        store.deleteReport(with: id)
        continue
      }
      out.append(["id": String(id), "report": json])
    }
    return out
  }

  static func delete(_ id: String) {
    guard let n = Int64(id) else { return }
    KSCrash.shared.reportStore?.deleteReport(with: n)
  }

  /// What a crash from now on carries: release, user, tags, breadcrumbs.
  static func setScope(_ scope: String) {
    KSCrash.shared.setUserInfo(scope as String?, forKey: scopeKey)
  }

  /// Crashes the app, to try the setup: an NSException or an abort.
  static func crash(_ kind: String) {
    DispatchQueue.main.async {
      if kind == "signal" {
        abort()
      }
      NSException(name: NSExceptionName("ZevSightTestException"), reason: "ZevSight test crash (nativeCrash)", userInfo: nil).raise()
    }
  }
}
