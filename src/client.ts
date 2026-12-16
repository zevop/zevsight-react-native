import * as crumbs from './breadcrumbs';
import { encodeScope, fromAndroid, fromKSCrash, type NativeCrashBody } from './crash';
import { appInfo, asyncStorage, deviceContexts, onAppState, platform } from './env';
import { nativeModule, type ZevSightNative } from './native';
import { defaultInApp, toExceptions } from './stack';
import { Transport } from './transport';
import type { Breadcrumb, ErrorBody, Level, Options, User, ZevSightEvent } from './types';
import { VERSION } from './version';

export interface CaptureOptions {
  /** false: it crashed the app (default true for captureException). */
  handled?: boolean;
  /** How it was caught: "onerror", "react.errorboundary"… */
  mechanism?: string;
  /** Attributes for this event only. */
  attrs?: Record<string, string>;
  /** Extra context sections for this event only. */
  contexts?: Record<string, Record<string, string>>;
  /** Group it yourself: events with the same values are one issue. */
  fingerprint?: string[];
}

interface State {
  o: Required<Pick<Options, 'service' | 'environment' | 'sampleRate' | 'maxBreadcrumbs' | 'maxErrorsPerMinute'>> & Options;
  t: Transport;
  inApp: (file: string) => boolean;
  session: string;
  release?: string;
  dist?: string;
  device: Record<string, Record<string, string>>;
  user?: User;
  attrs: Record<string, string>;
  contexts: Record<string, Record<string, string>>;
  crumbs: Breadcrumb[];
  sent: WeakSet<object>;
  minute: number;
  count: number;
}

type GlobalHandler = (error: unknown, isFatal?: boolean) => void;
interface ErrorUtilsLike {
  getGlobalHandler(): GlobalHandler;
  setGlobalHandler(h: GlobalHandler): void;
}
interface HermesLike {
  enablePromiseRejectionTracker?: (o: { allRejections: boolean; onUnhandled: (id: number, reason: unknown) => void; onHandled?: (id: number) => void }) => void;
}

let s: State | null = null;
let installed = false;
let rawFetch: typeof fetch | undefined;

const SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** How long a fatal error waits for its event to be sent or saved before the app is let go. */
const FATAL_WAIT_MS = 2000;

const newId = () => globalThis.crypto?.randomUUID?.() ?? Math.random().toString(16).slice(2) + Date.now().toString(16);

function safe<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

/**
 * Starts capturing: uncaught JS errors (fatal or not), unhandled promise
 * rejections and breadcrumbs, and sends what an earlier launch left unsent.
 * Call once, as early as you can (top of the root layout). Calling it again
 * replaces the options (the hooks stay installed once).
 */
export function init(options: Options): void {
  safe(() => {
    if (options.enabled === false) return;
    const service = SLUG.test(options.service) ? options.service : 'unknown';
    const environment = options.environment && SLUG.test(options.environment) ? options.environment : 'production';
    const endpoint = options.endpoint ?? 'https://ingest.zevsight.com';
    if (!installed) rawFetch = globalThis.fetch?.bind(globalThis);
    const app = safe(appInfo) ?? {};
    const storage = options.storage === undefined ? asyncStorage() : options.storage;
    const t = new Transport(endpoint, options.key, rawFetch, storage, options.appId ?? app.appId);
    s = {
      o: { ...options, service, environment, sampleRate: options.sampleRate ?? 1, maxBreadcrumbs: Math.min(options.maxBreadcrumbs ?? 50, 100), maxErrorsPerMinute: options.maxErrorsPerMinute ?? 30 },
      t,
      inApp: options.inApp ?? defaultInApp,
      session: s?.session ?? newId(),
      release: options.release ?? app.release,
      dist: options.dist ?? safe(platform),
      device: safe(() => deviceContexts(app)) ?? {},
      user: s?.user,
      attrs: s?.attrs ?? {},
      contexts: s?.contexts ?? {},
      crumbs: s?.crumbs ?? [],
      sent: s?.sent ?? new WeakSet(),
      minute: 0,
      count: 0,
    };
    const native = nativeModule();
    void t.restore().then(() => native && sendNativeCrashes(native, t));
    if (!installed) {
      installed = true;
      install();
    }
    syncScope(true);
  });
}

/**
 * Crashes an earlier launch's native handlers wrote: each becomes an error
 * event with the scope it crashed with, is saved in the queue, and only then
 * deleted from the native store, so a crash is never lost between the two.
 */
async function sendNativeCrashes(native: ZevSightNative, t: Transport): Promise<void> {
  const list = safe(() => native.takeCrashes()) ?? [];
  if (!list.length) return;
  const appId = s?.o.appId ?? safe(appInfo)?.appId;
  const done: string[] = [];
  for (const c of list.slice(0, 10)) {
    const body = safe(() => {
      const report = JSON.parse(c.report) as unknown;
      return platform() === 'ios' ? fromKSCrash(report) : fromAndroid(report, appId);
    });
    if (body && s && !ignored(body.exceptions[0]?.value ?? '') && Math.random() < s.o.sampleRate) send(crashEvent(body));
    done.push(c.id);
  }
  await t.save();
  for (const id of done) safe(() => native.deleteCrash(id));
  void t.flush();
}

function crashEvent(c: NativeCrashBody): ZevSightEvent {
  const st = s!;
  const sc = c.scope ?? {};
  const release = sc.release ?? st.release;
  const user = sc.user ?? st.user;
  const session = sc.session ?? st.session;
  const attrs: Record<string, string> = { ...(sc.attrs ?? st.attrs), 'session.id': session, 'sdk.name': 'zevsight.react-native', 'sdk.version': VERSION };
  if (release) attrs.release = release;
  if (user?.id) attrs['user.id'] = user.id;
  const contexts: Record<string, Record<string, string>> = { ...(sc.contexts ?? st.device) };
  if (attrs.route) contexts.screen = { ...contexts.screen, route: attrs.route };
  if (c.thread) contexts.thread = { name: c.thread };
  return {
    type: 'error',
    service: sc.service ?? st.o.service,
    environment: sc.environment ?? st.o.environment,
    ts: c.ts ?? new Date().toISOString(),
    attrs,
    body: {
      exceptions: c.exceptions,
      handled: false,
      mechanism: c.mechanism,
      platform: c.platform,
      release,
      dist: sc.dist ?? st.dist,
      user,
      session_id: session,
      breadcrumbs: sc.crumbs ?? [],
      contexts,
    },
  };
}

let scopeTimer: ReturnType<typeof setTimeout> | undefined;

/** Hands the native side what a crash from now on should carry (at most every 300 ms). */
function syncScope(now = false): void {
  const native = nativeModule();
  if (!native || !s) return;
  const write = () => {
    scopeTimer = undefined;
    const st = s;
    if (!st) return;
    const contexts: Record<string, Record<string, string>> = { ...st.device, ...st.contexts };
    safe(() =>
      native.setScope(
        encodeScope({ service: st.o.service, environment: st.o.environment, release: st.release, dist: st.dist, session: st.session, user: st.user, attrs: st.attrs, contexts, crumbs: st.crumbs }),
      ),
    );
  };
  if (now) {
    if (scopeTimer) clearTimeout(scopeTimer);
    write();
  } else if (!scopeTimer) scopeTimer = setTimeout(write, 300);
}

/**
 * Crashes the app in native code, to check that native crashes reach
 * ZevSight: the report is sent on the next launch. "exception" throws a
 * Java exception (Android) or an NSException (iOS); "signal" aborts.
 * Only works in a development or release build with the native module.
 */
export function nativeCrash(kind: 'exception' | 'signal' = 'exception'): void {
  syncScope(true);
  nativeModule()?.nativeCrash(kind);
}

function install(): void {
  const b = s!.o.breadcrumbs ?? {};
  const ours = (url: string) => !!s && url.startsWith((s.o.endpoint ?? 'https://ingest.zevsight.com').replace(/\/+$/, ''));
  if (b.console !== false) crumbs.console_(addBreadcrumb);
  if (b.http !== false) crumbs.http(addBreadcrumb, ours);

  const eu = (globalThis as { ErrorUtils?: ErrorUtilsLike }).ErrorUtils;
  if (eu?.getGlobalHandler && eu.setGlobalHandler) {
    const prev = eu.getGlobalHandler();
    eu.setGlobalHandler((error, isFatal) => {
      if (!isFatal) {
        capture(error, { handled: false, mechanism: 'onerror' });
        prev?.(error, isFatal);
        return;
      }
      // A fatal error ends the app when prev runs (release builds): send
      // or save the event first, for at most FATAL_WAIT_MS.
      capture(error, { handled: false, mechanism: 'onerror.fatal' });
      const t = s?.t;
      const done = t ? Promise.race([t.flush(), new Promise<void>((r) => setTimeout(r, FATAL_WAIT_MS))]).then(() => t.save()) : Promise.resolve();
      done.then(
        () => prev?.(error, isFatal),
        () => prev?.(error, isFatal),
      );
    });
  }

  const hermes = (globalThis as { HermesInternal?: HermesLike }).HermesInternal;
  safe(() =>
    hermes?.enablePromiseRejectionTracker?.({
      allRejections: true,
      onUnhandled: (_id, reason) => capture(reason, { handled: false, mechanism: 'onunhandledrejection' }, 'UnhandledRejection'),
    }),
  );

  onAppState((state) => {
    if (b.appState !== false) addBreadcrumb({ category: 'app', message: state });
    // Going to the background is the last reliable moment to send.
    if (state === 'background' || state === 'inactive') void s?.t.flush();
  });
}

function ignored(message: string): boolean {
  return (s?.o.ignoreErrors ?? []).some((p) => (typeof p === 'string' ? message.includes(p) : p.test(message)));
}

function allowed(): boolean {
  const st = s!;
  const m = Math.floor(Date.now() / 60_000);
  if (m !== st.minute) (st.minute = m), (st.count = 0);
  return ++st.count <= st.o.maxErrorsPerMinute;
}

function common(): Record<string, string> {
  const a: Record<string, string> = { ...s!.attrs, 'session.id': s!.session, 'sdk.name': 'zevsight.react-native', 'sdk.version': VERSION };
  if (s!.release) a.release = s!.release;
  if (s!.user?.id) a['user.id'] = s!.user.id;
  return a;
}

function send(e: ZevSightEvent): void {
  const out = s!.o.beforeSend ? safe(() => s!.o.beforeSend!(e)) : e;
  if (out) s!.t.push(out);
}

function capture(err: unknown, opts: CaptureOptions = {}, fallbackType?: string): void {
  safe(() => {
    if (!s) return;
    if (err && typeof err === 'object') {
      if (s.sent.has(err)) return; // the same error caught twice (a boundary, then the global handler)
      s.sent.add(err);
    }
    const exceptions = toExceptions(err, s.inApp, fallbackType);
    if (ignored(exceptions[0]?.value ?? '')) return;
    if (Math.random() >= s.o.sampleRate || !allowed()) return;
    send(errorEvent({ exceptions }, opts));
  });
}

function errorEvent(body: ErrorBody, opts: CaptureOptions): ZevSightEvent {
  const st = s!;
  const contexts: Record<string, Record<string, string>> = { ...st.device, ...st.contexts, ...opts.contexts };
  if (st.attrs.route) contexts.screen = { ...contexts.screen, route: st.attrs.route };
  return {
    type: 'error',
    service: st.o.service,
    environment: st.o.environment,
    ts: new Date().toISOString(),
    attrs: { ...common(), ...opts.attrs },
    body: {
      ...body,
      handled: opts.handled ?? true,
      mechanism: opts.mechanism ?? 'manual',
      platform: 'react-native',
      release: st.release,
      dist: st.dist,
      user: st.user,
      session_id: st.session,
      fingerprint: opts.fingerprint,
      breadcrumbs: st.crumbs.slice(),
      contexts,
    },
  };
}

/** Reports an error you caught. Never throws. */
export function captureException(err: unknown, opts?: CaptureOptions): void {
  capture(err, { handled: true, ...opts });
}

/** Reports something that is not an exception, as an error event without a stack. */
export function captureMessage(message: string, opts?: CaptureOptions): void {
  safe(() => {
    if (!s || ignored(message) || Math.random() >= s.o.sampleRate || !allowed()) return;
    send(errorEvent({ message: String(message).slice(0, 8192) }, opts ?? {}));
  });
}

/** Who is using the app: errors and logs carry user.id. Pass null when they sign out. */
export function setUser(user: User | null): void {
  if (!s) return;
  s.user = user ?? undefined;
  syncScope();
}

/** An attribute on every event from now on (searchable as attrs.<key>). */
export function setTag(key: string, value: string | null): void {
  if (!s) return;
  if (value == null) delete s.attrs[key];
  else s.attrs[key] = String(value).slice(0, 8192);
  syncScope();
}

/** The screen on display ("/orders/[id]"), for errors and logs. */
export function setRoute(route: string | null): void {
  if (!s) return;
  const before = s.attrs.route;
  setTag('route', route);
  if (route && route !== before) addBreadcrumb({ category: 'navigation', data: { from: before ?? '', to: route } });
}

/** A context section on every error from now on. Pass null to remove it. */
export function setContext(name: string, values: Record<string, string> | null): void {
  if (!s) return;
  if (values == null) delete s.contexts[name];
  else s.contexts[name] = values;
  syncScope();
}

/** Something that happened, kept for the next error (the last maxBreadcrumbs). */
export function addBreadcrumb(b: Omit<Breadcrumb, 'ts'> & { ts?: string }): void {
  if (!s) return;
  s.crumbs.push({ ts: new Date().toISOString(), ...b });
  if (s.crumbs.length > s.o.maxBreadcrumbs) s.crumbs.splice(0, s.crumbs.length - s.o.maxBreadcrumbs);
  syncScope();
}

function log(level: Level, message: string, attrs?: Record<string, string>): void {
  safe(() => {
    if (!s) return;
    addBreadcrumb({ category: 'log', level: level === 'warn' ? 'warning' : level, message: message.slice(0, 300) });
    send({ type: 'log', service: s.o.service, environment: s.o.environment, ts: new Date().toISOString(), severity: level, attrs: { ...common(), ...attrs }, body: { message: String(message) } });
  });
}

/** Log lines from the app, next to your server's (same session.id). */
export const logger = {
  debug: (m: string, a?: Record<string, string>) => log('debug', m, a),
  info: (m: string, a?: Record<string, string>) => log('info', m, a),
  warn: (m: string, a?: Record<string, string>) => log('warn', m, a),
  error: (m: string, a?: Record<string, string>) => log('error', m, a),
};

/** Sends what is queued now. Resolves when done; never rejects. */
export function flush(): Promise<void> {
  return s ? s.t.flush() : Promise.resolve();
}

/** This launch's session id (also attrs.session.id on every event). */
export function getSessionId(): string | undefined {
  return s?.session;
}

/** For tests: forget everything (hooks already installed stay). */
export function _reset(): void {
  s = null;
  if (scopeTimer) clearTimeout(scopeTimer);
  scopeTimer = undefined;
}
