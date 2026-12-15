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
    expect(body.exceptions![0]!.frames![0]).toMatchObject({ function: 'checkout', file: 'index.android.bundle', column: 93212 });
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
});
