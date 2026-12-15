import type { Exception, Frame } from './types';

const MAX_FRAMES = 50;
// Hermes in a release build: "    at fn (address at index.android.bundle:1:93212)"
const HERMES = /^\s*at (?:(.+?) \()?address at (.+?):(\d+):(\d+)\)?\s*$/;
// Hermes and JSC in development, V8: "    at fn (http://10.0.2.2:8081/index.bundle?platform=android:120:9)"
const V8 = /^\s*at (?:(.+?) \()?((?:[a-z][\w+.-]*:|\/).*?):(\d+):(\d+)\)?\s*$/i;
// JSC: "fn@http://localhost:8081/index.bundle:10:5"
const GECKO = /^\s*(.*?)@(.*?):(\d+):(\d+)\s*$/;

/** The frames of a stack string, innermost first. Native and unreadable lines are skipped. */
export function parseStack(stack: string | undefined, inApp: (file: string) => boolean): Frame[] {
  const frames: Frame[] = [];
  if (!stack) return frames;
  for (const line of stack.split('\n')) {
    const hermes = HERMES.exec(line);
    const m = hermes || V8.exec(line) || GECKO.exec(line);
    if (!m) continue;
    const file = m[2]!;
    let fn = (m[1] || '').replace(/^async /, '').replace(/^new /, '');
    fn = fn.replace(/[/<]+$/, '');
    // Hermes bytecode columns are 0-based offsets; every other column, and
    // the source map lookup, is 1-based.
    const f: Frame = { file, line: +m[3]!, column: +m[4]! + (hermes ? 1 : 0) };
    if (fn && fn !== '<anonymous>' && fn !== 'anonymous' && fn !== 'global') f.function = fn;
    f.in_app = inApp(file);
    frames.push(f);
    if (frames.length === MAX_FRAMES) break;
  }
  return frames;
}

/**
 * The app's own JS bundle: index.android.bundle and main.jsbundle in a
 * release build, the Metro bundle in development. Source maps decide
 * further (node_modules frames become not in-app once symbolicated).
 */
export function defaultInApp(file: string): boolean {
  return /(^|\/)(index\.android\.bundle|main\.jsbundle|[\w.-]+\.(?:bundle|hbc))(?=[?/&#]|$)/.test(file) && !/\/node_modules\//.test(file);
}

function str(v: unknown): string {
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
}

/** An Error (and its causes) as exceptions; anything else thrown as one exception without frames. */
export function toExceptions(err: unknown, inApp: (file: string) => boolean, fallbackType = 'Error'): Exception[] {
  const out: Exception[] = [];
  let e: unknown = err;
  const seen = new Set<unknown>();
  while (e != null && out.length < 5 && !seen.has(e)) {
    seen.add(e);
    if (e instanceof Error || (typeof e === 'object' && typeof (e as Error).message === 'string' && typeof (e as Error).stack === 'string')) {
      const x = e as Error;
      out.push({ type: x.name || x.constructor?.name || 'Error', value: x.message, frames: parseStack(x.stack, inApp) });
      e = (x as { cause?: unknown }).cause;
    } else {
      out.push({ type: fallbackType, value: str(e).slice(0, 1024) });
      break;
    }
  }
  return out;
}
