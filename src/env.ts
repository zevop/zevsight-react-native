// What the app and device are, from react-native and, when installed,
// expo-application and AsyncStorage. The optional modules are required
// inside try with literal names, so Metro bundles them when present and
// the app still builds when they are not.
import { AppState, Dimensions, Platform } from 'react-native';
import type { Storage } from './types';

interface ExpoApplication {
  applicationId?: string | null;
  nativeApplicationVersion?: string | null;
  nativeBuildVersion?: string | null;
}

declare const require: (name: string) => unknown;

function expoApplication(): ExpoApplication | null {
  try {
    return require('expo-application') as ExpoApplication;
  } catch {
    return null;
  }
}

export function asyncStorage(): Storage | null {
  try {
    const m = require('@react-native-async-storage/async-storage') as { default?: Storage } & Storage;
    const s = m?.default ?? m;
    return typeof s?.getItem === 'function' ? s : null;
  } catch {
    return null;
  }
}

export interface AppInfo {
  appId?: string;
  version?: string;
  build?: string;
  /** "<version>+<build>", the default release. */
  release?: string;
}

export function appInfo(): AppInfo {
  const a = expoApplication();
  const version = a?.nativeApplicationVersion ?? undefined;
  const build = a?.nativeBuildVersion ?? undefined;
  return {
    appId: a?.applicationId ?? undefined,
    version,
    build,
    release: version ? (build ? `${version}+${build}` : version) : undefined,
  };
}

export function platform(): string {
  return Platform.OS;
}

/** The os, device and screen sections of an error's context. */
export function deviceContexts(app: AppInfo): Record<string, Record<string, string>> {
  const c = (Platform.constants ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (v == null ? undefined : String(v));
  const clean = (o: Record<string, string | undefined>) =>
    Object.fromEntries(Object.entries(o).filter((e): e is [string, string] => !!e[1]));
  const win = Dimensions.get('window');
  const hermes = typeof (globalThis as { HermesInternal?: unknown }).HermesInternal === 'object';
  return {
    os: clean({ name: Platform.OS === 'ios' ? str(c.systemName) ?? 'iOS' : Platform.OS === 'android' ? 'Android' : Platform.OS, version: str(c.osVersion ?? c.Release ?? Platform.Version) }),
    device: clean({ model: str(c.Model ?? c.model), brand: str(c.Brand), manufacturer: str(c.Manufacturer), kind: str(c.interfaceIdiom) }),
    app: clean({ id: app.appId, version: app.version, build: app.build }),
    runtime: clean({ name: hermes ? 'hermes' : 'jsc', react_native: rnVersion(c) }),
    screen: { width: String(Math.round(win.width)), height: String(Math.round(win.height)), scale: String(win.scale) },
  };
}

function rnVersion(c: Record<string, unknown>): string | undefined {
  const v = c.reactNativeVersion as { major?: number; minor?: number; patch?: number } | undefined;
  return v && v.major != null ? `${v.major}.${v.minor}.${v.patch}` : undefined;
}

export function onAppState(fn: (state: string) => void): void {
  try {
    AppState.addEventListener('change', fn);
  } catch {
    /* no AppState (tests) */
  }
}
