// The native half of the SDK (iOS: KSCrash; Android: an uncaught-exception
// handler and a signal handler). It is an Expo module, so it exists in
// development and release builds but not in Expo Go; without it, the SDK
// still captures JS errors.

export interface NativeCrash {
  /** The report's id in the native store, to delete it once queued. */
  id: string;
  /** The report as JSON: KSCrash's format on iOS, ours on Android. */
  report: string;
}

export interface ZevSightNative {
  /** Crash reports written by earlier launches. */
  takeCrashes(): NativeCrash[];
  deleteCrash(id: string): void;
  /** What a crash from now on should carry: release, user, tags, breadcrumbs. */
  setScope(scope: string): void;
  /** Crashes the app natively, to try the setup. */
  nativeCrash(kind: string): void;
}

export function nativeModule(): ZevSightNative | null {
  try {
    const m = (globalThis as { expo?: { modules?: Record<string, unknown> } }).expo?.modules?.ZevSight as ZevSightNative | undefined;
    return m && typeof m.takeCrashes === 'function' ? m : null;
  } catch {
    return null;
  }
}
