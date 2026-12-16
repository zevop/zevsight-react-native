import ExpoModulesCore

public class ZevSightModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ZevSight")

    // Normally installed already, when the app started (ZevSightAppDelegateSubscriber).
    OnCreate {
      ZevSightCrashes.install()
    }

    Function("takeCrashes") { () -> [[String: String]] in
      ZevSightCrashes.take()
    }

    Function("deleteCrash") { (id: String) in
      ZevSightCrashes.delete(id)
    }

    Function("setScope") { (scope: String) in
      ZevSightCrashes.setScope(scope)
    }

    Function("nativeCrash") { (kind: String) in
      ZevSightCrashes.crash(kind)
    }
  }
}
