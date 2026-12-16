# @zevsight/react-native

Errors and crashes from React Native and Expo apps to [ZevSight](https://zevsight.com). Errors are grouped into issues on each service's **Errors** tab, with the stack, the release, the device, the user, and what happened just before.

No dependencies. It never throws into your app.

```sh
npx expo install @zevsight/react-native @react-native-async-storage/async-storage expo-application
```

`@react-native-async-storage/async-storage` keeps unsent errors through a crash or a lost connection, and `expo-application` fills in the release and app id. Both are optional in Expo apps. In a bare React Native app, install both, or set `transformer.allowOptionalDependencies: true` in `metro.config.js`.

## Set up

Create a **client key** in ZevSight: open the project, then **Create → Client key (browser, app)**, and add your app's bundle and package ids (`com.acme.shop`). A client key is public: it ships in your app, and can only send logs and errors to that one project.

```tsx
// app/_layout.tsx
import { init, ErrorBoundary, useZevSightRoute } from '@zevsight/react-native';
import { Stack, usePathname } from 'expo-router';

init({
  key: 'zsc_…',
  service: 'shop-app',          // the service in ZevSight
  environment: 'production',
  enabled: !__DEV__,
});

export default function RootLayout() {
  useZevSightRoute(usePathname());
  return (
    <ErrorBoundary fallback={({ reset }) => <TryAgain onPress={reset} />}>
      <Stack />
    </ErrorBoundary>
  );
}
```

From then on:

- **Crashes**: an uncaught JS error. When it is fatal, the event is sent (or saved, when offline) before the app closes.
- **Unhandled promise rejections** (Hermes).
- **Errors you catch**: `captureException(err)`, `captureMessage('…')`.
- **Logs**: `logger.info('Checkout opened', { cart: '3 items' })`.

## Native crashes

A crash in native code is caught too, in development and release builds (not in Expo Go):

- **iOS**: signals, Mach exceptions, Objective-C and C++ exceptions, recorded with [KSCrash](https://github.com/kstenerud/KSCrash).
- **Android**: Java and Kotlin exceptions, and crashes in native libraries (SIGSEGV, SIGABRT…).

The app still closes as it would. The crash is written on the device and sent the next time the app opens, with the release, user, tags, screen and breadcrumbs of the moment it crashed. A fatal JS error is sent once, with its JS stack, not again as a native crash.

To check your setup, crash on purpose, then open the app again:

```ts
import { nativeCrash } from '@zevsight/react-native';

nativeCrash();          // a Java exception (Android) or an NSException (iOS)
nativeCrash('signal');  // SIGSEGV (Android) or abort (iOS)
```

Native frames show the library and function (`libhermes.so`, `-[RCTView layoutSubviews]`). Not resolved yet: your app's own native symbols on iOS, which release builds strip, and Java class names on Android when R8 renames them (on by default since Expo SDK 58).

## Readable stacks (source maps)

A release build runs Hermes bytecode, so a crash says `address at index.android.bundle:1:93212`. Add the config plugin and ZevSight shows your file, line and code instead:

```json
// app.json
{ "expo": { "plugins": ["@zevsight/react-native"] } }
```

Then give your builds an **ingest token** (`zsi_…`, from the project's **Create → Ingest token**). It is secret: never put it in your app or in `app.json`.

```sh
eas env:create --name ZEVSIGHT_INGEST_KEY --value zsi_… --visibility secret --environment production
```

Each iOS and Android release build then uploads its source map for the release (`<version>+<build>`) and platform the SDK reports. Without the key, the build still succeeds, and stacks from that build stay unreadable.

| Env | |
|---|---|
| `ZEVSIGHT_INGEST_KEY` | The ingest token |
| `ZEVSIGHT_RELEASE` | Only if you pass your own `release` to `init` |
| `ZEVSIGHT_FAIL_ON_ERROR=true` | Fail the build when the upload fails |
| `ZEVSIGHT_SOURCEMAPS=false` | Skip the upload |

Bare React Native: the same plugin edits are `apply from` [`zevsight.gradle`](zevsight.gradle) in `android/app/build.gradle`, and on iOS `SOURCEMAP_FILE` plus [`scripts/upload-sourcemap.js`](scripts/upload-sourcemap.js) in the **Bundle React Native code and images** phase. Over-the-air updates (`eas update`) are not covered yet.

## What comes with each error

| | |
|---|---|
| Release and dist | `release` defaults to `<version>+<build>` from expo-application (`1.4.2+87`); `dist` to `ios` or `android` |
| Device | OS and version, model, brand, screen size, Hermes or JSC, React Native version |
| App | Bundle or package id, version, build |
| Screen | The route from `useZevSightRoute` |
| User | `setUser({ id })`: your own id, never an email |
| Breadcrumbs | Screens, requests (method, URL without query, status, time), console, app state |

## Options

| Option | Default | |
|---|---|---|
| `key` | | The client key, `zsc_…` |
| `service` | | The service name in ZevSight |
| `environment` | `production` | |
| `release`, `dist` | `<version>+<build>`, the platform | Must match the release your source maps are uploaded for |
| `appId` | expo-application's id | Sent so a key limited to app ids accepts it |
| `sampleRate` | `1` | Share of errors sent |
| `beforeSend(event)` | | Change an event, or return `null` to drop it |
| `ignoreErrors` | | Strings or regexes |
| `storage` | AsyncStorage when installed | Where unsent events wait; `null` for memory only |
| `maxBreadcrumbs` | `50` | At most 100 |
| `breadcrumbs` | all on | `{ console, http, appState }`, each can be `false` |
| `maxErrorsPerMinute` | `30` | Stops an error loop from flooding your quota |
| `enabled` | `true` | `false` to capture nothing, for example `!__DEV__` |

## Delivery

Events go in batches of up to 20, a second after the first one, and when the app goes to the background. Unsent events (at most 100) are kept in storage and sent on the next launch. If ZevSight asks it to slow down, or there is no connection, the SDK waits and tries again.

## Privacy

Request URLs are kept without their query string. Request and response bodies, headers and text on screen are never read. The user is only what you pass to `setUser`. Use `beforeSend` to remove anything else.

## License

MIT
