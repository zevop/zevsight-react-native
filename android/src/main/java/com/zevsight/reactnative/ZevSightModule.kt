package com.zevsight.reactnative

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class ZevSightModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("ZevSight")

    // Normally installed already, when the app started (ZevSightPackage).
    OnCreate {
      appContext.reactContext?.applicationContext?.let { CrashStore.install(it) }
    }

    Function("takeCrashes") { CrashStore.take() }

    Function("deleteCrash") { id: String -> CrashStore.delete(id) }

    Function("setScope") { scope: String -> CrashStore.setScope(scope) }

    Function("nativeCrash") { kind: String -> CrashStore.crash(kind) }
  }
}
