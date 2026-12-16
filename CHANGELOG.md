# Changelog

## Unreleased

- Native crashes: KSCrash on iOS (signals, Mach exceptions, Objective-C and C++ exceptions); on Android, Java and Kotlin exceptions and native signals (SIGSEGV, SIGABRT…). Written on the device and sent on the next launch, with the release, user, tags and breadcrumbs of the moment of the crash. Needs a development or release build, not Expo Go.
- `nativeCrash()` to check the setup.
- A fatal JS error is sent once, not again as the native crash it causes.

## 0.2.0

- Readable stacks for release builds: the Expo config plugin (`"plugins": ["@zevsight/react-native"]`) uploads the Hermes source map of every iOS and Android release build, with `ZEVSIGHT_INGEST_KEY` set.
- Hermes bytecode columns are sent 1-based, so they match the source map.

## 0.1.0

- First version: uncaught JS errors (fatal ones sent or saved before the app closes), unhandled promise rejections on Hermes, `captureException`, `captureMessage`, `logger`, user, tags, context, route.
- Hermes release stacks (`address at index.android.bundle:1:93212`) read for source maps.
- Unsent events kept in AsyncStorage and sent on the next launch.
- Device, OS, app and runtime context; `release` and app id from expo-application.
- `ErrorBoundary` and `useZevSightRoute`.
