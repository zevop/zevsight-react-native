import ExpoModulesCore

/// Installs crash capture when the app starts, before any JS runs.
public class ZevSightAppDelegateSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    ZevSightCrashes.install()
    return true
  }
}
