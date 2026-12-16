import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { _setAppState } from './react-native-mock';
import type { Storage, ZevSightEvent } from '../src/types';

type Handler = (e: unknown, fatal?: boolean) => void;
const calls: Array<{ url: string; headers: Record<string, string>; events: ZevSightEvent[] }> = [];
let status = 202;
let offline = false;
let prevHandler: Handler;
let onUnhandled: ((id: number, reason: unknown) => void) | undefined;

const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
  if (offline) throw new TypeError('Network request failed');
  calls.push({ url, headers: init.headers as Record<string, string>, events: JSON.parse(String(init.body)).events });
  return new Response('{}', { status });
});

function memoryStorage(): Storage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: async (k) => data.get(k) ?? null,
    setItem: async (k, v) => void data.set(k, v),
    removeItem: async (k) => void data.delete(k),
  };
}

const prev = vi.fn();
beforeAll(() => {
  // What React Native and Hermes put on the global object.
  const g = globalThis as Record<string, unknown>;
  g.fetch = fetchMock;
  prevHandler = prev;
  g.ErrorUtils = { getGlobalHandler: () => prevHandler, setGlobalHandler: (h: Handler) => (prevHandler = h) };
  g.HermesInternal = { enablePromiseRejectionTracker: (o: { onUnhandled: typeof onUnhandled }) => (onUnhandled = o.onUnhandled) };
});

afterEach(() => {
  calls.length = 0;
  status = 202;
  offline = false;
  prev.mockClear();
});

async function load() {
  const c = await import('../src/client');
  c._reset();
  return c;
}

describe('@zevsight/react-native', () => {
  it('a fatal JS error is sent before the app is let go, with device context', async () => {
    const c = await load();
    c.init({ key: 'zsc_test', service: 'shop-app', release: '1.4.2+87', appId: 'com.zev.shop', storage: null });
    c.setUser({ id: 'u_1' });
    c.setRoute('/orders/[id]');
    const err = new TypeError("Cannot read property 'total' of undefined");
    err.stack = `TypeError: x\n    at checkout (address at index.android.bundle:1:93212)`;
    prevHandler(err, true);
    expect(prev).not.toHaveBeenCalled(); // waits for the send
    await vi.waitFor(() => expect(prev).toHaveBeenCalledWith(err, true));
    expect(calls).toHaveLength(1);
    const { headers, events } = calls[0]!;
    expect(headers['X-ZevSight-App']).toBe('com.zev.shop');
    expect(headers.Authorization).toBe('Bearer zsc_test');
    const e = events[0]!;
    const body = e.body as import('../src/types').ErrorBody;
    expect(body).toMatchObject({ handled: false, mechanism: 'onerror.fatal', platform: 'react-native', release: '1.4.2+87', dist: 'android', user: { id: 'u_1' } });
    expect(body.exceptions![0]!.frames![0]).toMatchObject({ function: 'checkout', file: 'index.android.bundle', column: 93213 });
    expect(body.contexts).toMatchObject({ os: { name: 'Android', version: '14' }, device: { model: 'Pixel 8' }, screen: { route: '/orders/[id]' }, runtime: { react_native: '0.86.3' } });
    expect(body.breadcrumbs!.some((b) => b.category === 'navigation')).toBe(true);
    expect(e.attrs).toMatchObject({ 'sdk.name': 'zevsight.react-native', release: '1.4.2+87', 'user.id': 'u_1' });
  });

  it('a non-fatal error and an unhandled rejection', async () => {
    const c = await load();
    c.init({ key: 'zsc_test', service: 'shop-app', storage: null });
    prevHandler(new Error('soft'), false);
    expect(prev).toHaveBeenCalledTimes(1);
    onUnhandled!(1, 'nope');
    await c.flush();
    const bodies = calls.flatMap((x) => x.events).map((e) => e.body as import('../src/types').ErrorBody);
    expect(bodies.map((b) => b.mechanism)).toEqual(['onerror', 'onunhandledrejection']);
    expect(bodies[1]!.exceptions![0]).toEqual({ type: 'UnhandledRejection', value: 'nope' });
    expect(bodies[0]!.dist).toBe('android');
  });

  it('offline: kept in storage and sent on the next launch', async () => {
    const storage = memoryStorage();
    let c = await load();
    c.init({ key: 'zsc_test', service: 'shop-app', storage });
    offline = true;
    c.captureMessage('payment sheet failed to open');
    await c.flush();
    expect(calls).toHaveLength(0);
    expect(JSON.parse(storage.data.get('zevsight.queue.v1')!)).toHaveLength(1);

    // The app is closed and opened again, now online.
    offline = false;
    c = await load();
    c.init({ key: 'zsc_test', service: 'shop-app', storage });
    await vi.waitFor(async () => {
      await c.flush();
      expect(calls.flatMap((x) => x.events).map((e) => (e.body as { message?: string }).message)).toContain('payment sheet failed to open');
    });
    expect(storage.data.has('zevsight.queue.v1')).toBe(false);
  });

  it('sends when the app goes to the background', async () => {
    const c = await load();
    c.init({ key: 'zsc_test', service: 'shop-app', storage: null });
    c.logger.info('checkout opened');
    expect(calls).toHaveLength(0);
    _setAppState('background');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
  });

  it('enabled: false captures nothing', async () => {
    const c = await load();
    c.init({ key: 'zsc_test', service: 'shop-app', enabled: false });
    c.captureException(new Error('x'));
    await c.flush();
    expect(calls).toHaveLength(0);
  });
  it('sends crashes an earlier launch wrote natively, with the scope they crashed with, then deletes them', async () => {
    const { readFileSync } = await import('node:fs');
    const report = readFileSync(new URL('./fixtures/android-java.json', import.meta.url), 'utf8');
    const deleted: string[] = [];
    const scopes: string[] = [];
    const storage = memoryStorage();
    let savedBeforeDelete = false;
    (globalThis as Record<string, unknown>).expo = {
      modules: {
        ZevSight: {
          takeCrashes: () => [{ id: 'java-1.json', report }],
          deleteCrash: (id: string) => {
            savedBeforeDelete = [...storage.data.values()].some((v) => v.includes('Recorder not started'));
            deleted.push(id);
          },
          setScope: (j: string) => scopes.push(j),
          nativeCrash: () => {},
        },
      },
    };
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const c = await load();
      c.init({ key: 'zsc_test', service: 'zevthread-mobile', release: '1.0.8+43', appId: 'com.zevop.zevthread', storage });
      expect(scopes).toHaveLength(1); // the scope is on the native side from the start
      c.setUser({ id: 'u_9' });
      c.addBreadcrumb({ category: 'ui', message: 'tap' });
      expect(scopes).toHaveLength(1); // changes are batched…
      await vi.advanceTimersByTimeAsync(300);
      expect(scopes).toHaveLength(2); // …and written once
      expect(JSON.parse(scopes[1]!)).toMatchObject({ service: 'zevthread-mobile', release: '1.0.8+43', user: { id: 'u_9' }, crumbs: [{ message: 'tap' }] });
      vi.useRealTimers();
      await c.flush();
      await new Promise((r) => setTimeout(r, 10));
      await c.flush();
      expect(deleted).toEqual(['java-1.json']);
      expect(savedBeforeDelete).toBe(true);
      const e = calls.flatMap((x) => x.events).find((x) => x.type === 'error')!;
      expect(e.ts).toBe('2025-12-15T12:00:00.123Z');
      expect(e.attrs).toMatchObject({ release: '1.0.7+42', 'session.id': 's-crashed' }); // the launch that crashed, not this one
      const body = e.body as import('../src/types').ErrorBody;
      expect(body).toMatchObject({ handled: false, mechanism: 'native.uncaught_exception', platform: 'java', release: '1.0.7+42', dist: 'android' });
      expect(body.exceptions![0]!.frames![0]).toMatchObject({ module: 'com.zevop.zevthread.voice.Recorder', in_app: true });
    } finally {
      vi.useRealTimers();
      delete (globalThis as Record<string, unknown>).expo;
    }
  });
});
