// Native crash reports, from the previous launches, as error bodies.
// iOS reports are KSCrash's JSON; Android reports are written by our own
// handlers (android/…/CrashStore.kt). Both carry the scope the JS side
// last handed to the native side, so a crash has the release, user, tags
// and breadcrumbs of the moment it happened.

import type { Breadcrumb, Exception, Frame, User } from './types';

/** What the JS side keeps on the native side for the next crash. */
export interface Scope {
  service?: string;
  environment?: string;
  release?: string;
  dist?: string;
  session?: string;
  user?: User;
  attrs?: Record<string, string>;
  contexts?: Record<string, Record<string, string>>;
  crumbs?: Breadcrumb[];
}

export interface NativeCrashBody {
  ts?: string;
  platform: 'cocoa' | 'java' | 'native';
  mechanism: string;
  exceptions: Exception[];
  thread?: string;
  scope?: Scope;
}

/** How many breadcrumbs a crash keeps, and the most the scope may weigh. */
export const SCOPE_CRUMBS = 30;
export const MAX_SCOPE_BYTES = 48 * 1024;

const MAX_FRAMES = 100;

/** The scope as JSON, under MAX_SCOPE_BYTES (dropping breadcrumbs first). */
export function encodeScope(s: Scope): string {
  let crumbs = (s.crumbs ?? []).slice(-SCOPE_CRUMBS);
  for (;;) {
    const json = JSON.stringify({ ...s, crumbs });
    if (json.length <= MAX_SCOPE_BYTES || crumbs.length === 0) return json.length <= MAX_SCOPE_BYTES ? json : JSON.stringify({ ...s, crumbs: [], contexts: undefined });
    crumbs = crumbs.slice(Math.ceil(crumbs.length / 2));
  }
}

function decodeScope(v: unknown): Scope | undefined {
  if (typeof v !== 'string' || !v) return undefined;
  try {
    const s = JSON.parse(v) as Scope;
    return s && typeof s === 'object' ? s : undefined;
  } catch {
    return undefined;
  }
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : typeof v === 'number' ? String(v) : undefined);
const hex = (v: unknown): string | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? '0x' + v.toString(16) : typeof v === 'string' && /^0x[0-9a-f]+$/i.test(v) ? v.toLowerCase() : undefined;
const base = (p: string | undefined) => (p ? p.slice(p.lastIndexOf('/') + 1) : undefined);

/** A time in seconds, milliseconds or microseconds since 1970, or an ISO string. */
function when(v: unknown): string | undefined {
  if (typeof v === 'string') {
    const t = Date.parse(v);
    return Number.isNaN(t) ? undefined : new Date(t).toISOString();
  }
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return undefined;
  const ms = v > 1e14 ? v / 1000 : v > 1e11 ? v : v * 1000;
  return new Date(ms).toISOString();
}

function nativeFrame(f: { addr?: unknown; image?: unknown; symbol?: unknown }, inApp: boolean): Frame {
  const fr: Frame = {};
  const sym = str(f.symbol);
  if (sym && sym !== '<redacted>') fr.function = sym;
  const img = base(str(f.image));
  if (img) fr.module = img;
  const addr = hex(f.addr);
  if (addr) fr.instruction_addr = addr;
  fr.in_app = inApp;
  return fr;
}

// ---------------------------------------------------------------- iOS

/** A KSCrash report, or null when it is not one we send. */
export function fromKSCrash(report: unknown): NativeCrashBody | null {
  const r = obj(report);
  const crash = obj(r.crash);
  const err = obj(crash.error);
  const type = str(err.type);
  if (!type || type === 'user') return null;
  const ns = obj(err.nsexception);
  const nsName = str(ns.name);
  // A fatal JS error ends in RCTFatal, which raises this. The JS side
  // already sent that error with its JS stack.
  if (nsName?.startsWith('RCTFatalException') || str(err.reason)?.startsWith('Unhandled JS Exception')) return null;

  const sig = obj(err.signal);
  const mach = obj(err.mach);
  const cpp = obj(err.cpp_exception);
  let xType: string;
  let value: string | undefined;
  switch (type) {
    case 'nsexception':
      xType = nsName ?? 'NSException';
      value = str(ns.reason) ?? str(err.reason);
      break;
    case 'cpp_exception':
      xType = str(cpp.name) ?? 'C++ exception';
      value = str(err.reason);
      break;
    case 'mach':
      xType = str(mach.exception_name) ?? 'EXC_UNKNOWN';
      value = [str(mach.code_name) ?? str(sig.name), hex(err.address) && `at ${hex(err.address)}`].filter(Boolean).join(' ') || str(err.reason);
      break;
    case 'signal':
      xType = str(sig.name) ?? `signal ${str(sig.signal) ?? ''}`.trim();
      value = [str(sig.code_name), hex(err.address) && `at ${hex(err.address)}`].filter(Boolean).join(' ') || str(err.reason);
      break;
    default:
      xType = type;
      value = str(err.reason);
  }

  const system = obj(r.system);
  const exe = str(system.CFBundleExecutable);
  const threads = Array.isArray(crash.threads) ? (crash.threads as unknown[]).map(obj) : [];
  const crashed = threads.find((t) => t.crashed === true) ?? threads[0];
  const contents = crashed ? obj(crashed.backtrace).contents : undefined;
  const frames = (Array.isArray(contents) ? (contents as unknown[]) : []).slice(0, MAX_FRAMES).map((c) => {
    const f = obj(c);
    return nativeFrame({ addr: f.instruction_addr, image: f.object_name, symbol: f.symbol_name }, !!exe && f.object_name === exe);
  });

  const ex: Exception = { type: xType, frames };
  if (value) ex.value = value.slice(0, 8192);
  return {
    ts: when(obj(r.report).timestamp),
    platform: 'cocoa',
    mechanism: `native.${type}`,
    exceptions: [ex],
    thread: crashed ? str(crashed.name) ?? str(crashed.dispatch_queue) : undefined,
    scope: decodeScope(obj(r.user).zevsight),
  };
}

// ---------------------------------------------------------------- Android

const SIGNAL_CODES: Record<string, Record<number, string>> = {
  SIGSEGV: { 1: 'SEGV_MAPERR', 2: 'SEGV_ACCERR' },
  SIGBUS: { 1: 'BUS_ADRALN', 2: 'BUS_ADRERR', 3: 'BUS_OBJERR' },
  SIGFPE: { 1: 'FPE_INTDIV', 2: 'FPE_INTOVF', 3: 'FPE_FLTDIV' },
  SIGILL: { 1: 'ILL_ILLOPC', 2: 'ILL_ILLOPN', 4: 'ILL_ILLTRP' },
};

/**
 * One of our Android reports: {kind: "java", exceptions: […]} from the
 * uncaught-exception handler, or {kind: "signal", signal: {…}, frames: […]}
 * from the signal handler. appId marks the app's own Java classes in-app.
 */
export function fromAndroid(report: unknown, appId?: string): NativeCrashBody | null {
  const r = obj(report);
  const scope = decodeScope(r.scope);
  if (r.kind === 'java') {
    const list = Array.isArray(r.exceptions) ? (r.exceptions as unknown[]).map(obj) : [];
    if (!list.length) return null;
    // The JS side already sent a fatal JS error, with its JS stack.
    if (list.some((x) => str(x.type) === 'com.facebook.react.common.JavascriptException')) return null;
    const own = appId ? appId + '.' : undefined;
    const exceptions = list.slice(0, 5).map((x) => {
      const frames = (Array.isArray(x.frames) ? (x.frames as unknown[]) : []).slice(0, MAX_FRAMES).map((v) => {
        const f = obj(v);
        const fr: Frame = {};
        const module = str(f.module);
        if (module) fr.module = module;
        if (str(f.function)) fr.function = str(f.function);
        if (str(f.file)) fr.file = str(f.file);
        if (typeof f.line === 'number' && f.line > 0) fr.line = f.line;
        fr.in_app = !!own && !!module && module.startsWith(own);
        return fr;
      });
      const ex: Exception = { type: str(x.type) ?? 'java.lang.Throwable', frames };
      if (str(x.value)) ex.value = str(x.value)!.slice(0, 8192);
      return ex;
    });
    return { ts: when(r.ts), platform: 'java', mechanism: 'native.uncaught_exception', exceptions, thread: str(r.thread), scope };
  }
  if (r.kind === 'signal') {
    const sig = obj(r.signal);
    const name = str(sig.name) ?? `signal ${str(sig.number) ?? ''}`.trim();
    const code = typeof sig.code === 'number' ? SIGNAL_CODES[name]?.[sig.code] ?? `code ${sig.code}` : undefined;
    const value = [code, hex(sig.addr) && `at ${hex(sig.addr)}`].filter(Boolean).join(' ');
    const frames = (Array.isArray(r.frames) ? (r.frames as unknown[]) : []).slice(0, MAX_FRAMES).map((v) => {
      const f = obj(v);
      return nativeFrame({ addr: f.addr, image: f.image, symbol: f.symbol }, false);
    });
    const ex: Exception = { type: name, frames };
    if (value) ex.value = value;
    return { ts: when(r.ts), platform: 'native', mechanism: 'native.signal', exceptions: [ex], thread: str(r.thread), scope };
  }
  return null;
}
