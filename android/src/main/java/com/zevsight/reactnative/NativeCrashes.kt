package com.zevsight.reactnative

/** The signal handler in libzevsight-crash (src/main/cpp/zevsight_crash.c). */
internal object NativeCrashes {
  @JvmStatic external fun install(dir: String)

  @JvmStatic external fun setScope(scope: String)

  @JvmStatic external fun crash()
}
