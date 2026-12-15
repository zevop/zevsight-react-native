# Changelog

## Unreleased

- First version: uncaught JS errors (fatal ones sent or saved before the app closes), unhandled promise rejections on Hermes, `captureException`, `captureMessage`, `logger`, user, tags, context, route.
- Hermes release stacks (`address at index.android.bundle:1:93212`) read for source maps.
- Unsent events kept in AsyncStorage and sent on the next launch.
- Device, OS, app and runtime context; `release` and app id from expo-application.
- `ErrorBoundary` and `useZevSightRoute`.
