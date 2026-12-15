# Changelog

## Unreleased

- Readable stacks for release builds: the Expo config plugin (`"plugins": ["@zevsight/react-native"]`) uploads the Hermes source map of every iOS and Android release build, with `ZEVSIGHT_INGEST_KEY` set.
- Hermes bytecode columns are sent 1-based, so they match the source map.

## 0.1.0

- First version: uncaught JS errors (fatal ones sent or saved before the app closes), unhandled promise rejections on Hermes, `captureException`, `captureMessage`, `logger`, user, tags, context, route.
- Hermes release stacks (`address at index.android.bundle:1:93212`) read for source maps.
- Unsent events kept in AsyncStorage and sent on the next launch.
- Device, OS, app and runtime context; `release` and app id from expo-application.
- `ErrorBoundary` and `useZevSightRoute`.
