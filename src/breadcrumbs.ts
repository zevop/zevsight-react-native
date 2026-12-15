import type { Breadcrumb } from './types';

type Add = (b: Omit<Breadcrumb, 'ts'>) => void;

const cut = (s: string, n = 300) => (s.length > n ? s.slice(0, n) + '…' : s);

/** A URL without its query and fragment (they often carry tokens and personal data). */
export function bareUrl(u: string): string {
  return cut(u.split(/[?#]/)[0] ?? '', 200);
}

function text(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v instanceof Error) return `${v.name}: ${v.message}`;
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
}

export function console_(add: Add): void {
  const levels = { debug: 'debug', info: 'info', log: 'info', warn: 'warning', error: 'error' } as const;
  for (const name of Object.keys(levels) as Array<keyof typeof levels>) {
    const orig = console[name];
    if (typeof orig !== 'function') continue;
    console[name] = function (...args: unknown[]) {
      try {
        add({ category: 'console', level: levels[name], message: cut(args.map(text).join(' ')) });
      } catch {
        /* never break the app */
      }
      return orig.apply(this, args);
    };
  }
}

/**
 * Requests: method, URL (no query), status and time. Never bodies or
 * headers. React Native's fetch is built on XMLHttpRequest, so wrapping
 * XHR sees both, once each.
 */
export function http(add: Add, skip: (url: string) => boolean): void {
  const X = (globalThis as { XMLHttpRequest?: typeof XMLHttpRequest }).XMLHttpRequest;
  if (!X?.prototype) return;
  const open = X.prototype.open;
  const send = X.prototype.send;
  type Tagged = XMLHttpRequest & { __zs?: { method: string; url: string } };
  X.prototype.open = function (this: Tagged, method: string, url: string | URL, ...rest: unknown[]) {
    this.__zs = { method: String(method).toUpperCase(), url: String(url) };
    return (open as (...a: unknown[]) => void).call(this, method, url, ...rest);
  } as typeof X.prototype.open;
  X.prototype.send = function (this: Tagged, body?: Document | XMLHttpRequestBodyInit | null) {
    const info = this.__zs;
    if (info && !skip(info.url)) {
      const start = Date.now();
      try {
        this.addEventListener('loadend', () => {
          try {
            const s = this.status;
            add({
              category: 'http',
              level: s === 0 || s >= 500 ? 'error' : s >= 400 ? 'warning' : undefined,
              data: { method: info.method, url: bareUrl(info.url), status: s ? String(s) : 'failed', ms: String(Date.now() - start) },
            });
          } catch {
            /* never break the app */
          }
        });
      } catch {
        /* an XHR without events */
      }
    }
    return send.call(this, body);
  };
}
