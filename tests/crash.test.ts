import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { encodeScope, fromAndroid, fromKSCrash, MAX_SCOPE_BYTES } from '../src/crash';

const fixture = (f: string) => JSON.parse(readFileSync(join(__dirname, 'fixtures', f), 'utf8')) as unknown;

describe('fromKSCrash', () => {
  it('reads an NSException with the crashed thread, in-app frames and the scope at the crash', () => {
    const c = fromKSCrash(fixture('kscrash-nsexception.json'))!;
    expect(c.platform).toBe('cocoa');
    expect(c.mechanism).toBe('native.nsexception');
    expect(c.ts).toBe('2025-12-15T12:00:00.123Z');
    expect(c.thread).toBe('com.apple.main-thread');
    expect(c.exceptions[0]!.type).toBe('NSRangeException');
    expect(c.exceptions[0]!.value).toContain('index 3 beyond bounds');
    expect(c.exceptions[0]!.frames).toEqual([
      { function: '__pthread_kill', module: 'libsystem_kernel.dylib', instruction_addr: '0x180002360', in_app: false },
      { function: '-[ZTVoiceRecorder stop]', module: 'ZevThread', instruction_addr: '0x100007fc0', in_app: true },
      { module: 'ZevThread', instruction_addr: '0x100020660', in_app: true },
    ]);
    expect(c.scope).toMatchObject({ release: '1.0.7+42', session: 's-crashed', user: { id: 'u_1' }, attrs: { route: '/chat/[id]' } });
  });

  it('names signals and skips what the JS side already sent', () => {
    const r = fixture('kscrash-nsexception.json') as { crash: { error: Record<string, unknown> } };
    r.crash.error = { type: 'signal', signal: { signal: 11, name: 'SIGSEGV', code: 1, code_name: 'SEGV_MAPERR' }, address: 16 };
    expect(fromKSCrash(r)!.exceptions[0]).toMatchObject({ type: 'SIGSEGV', value: 'SEGV_MAPERR at 0x10' });
    r.crash.error = { type: 'nsexception', nsexception: { name: 'RCTFatalException: Unhandled JS Exception: boom', reason: 'boom' } };
    expect(fromKSCrash(r)).toBeNull();
    expect(fromKSCrash({})).toBeNull();
    expect(fromKSCrash('nonsense')).toBeNull();
  });
});

describe('fromAndroid', () => {
  it('reads a Java crash with its causes; the app’s own classes are in-app', () => {
    const c = fromAndroid(fixture('android-java.json'), 'com.zevop.zevthread')!;
    expect(c).toMatchObject({ platform: 'java', mechanism: 'native.uncaught_exception', thread: 'main', ts: '2025-12-15T12:00:00.123Z' });
    expect(c.exceptions.map((x) => x.type)).toEqual(['java.lang.IllegalStateException', 'java.io.IOException']);
    expect(c.exceptions[0]!.frames![0]).toEqual({ module: 'com.zevop.zevthread.voice.Recorder', function: 'stop', file: 'Recorder.kt', line: 88, in_app: true });
    expect(c.exceptions[0]!.frames![1]!.in_app).toBe(false);
    expect(c.scope).toMatchObject({ release: '1.0.7+42', dist: 'android' });
  });

  it('skips a fatal JS error, which the JS side already sent', () => {
    const r = fixture('android-java.json') as { exceptions: { type: string }[] };
    r.exceptions[0]!.type = 'com.facebook.react.common.JavascriptException';
    expect(fromAndroid(r, 'com.zevop.zevthread')).toBeNull();
  });

  it('reads a signal crash with library and symbol per frame', () => {
    const c = fromAndroid(fixture('android-signal.json'))!;
    expect(c).toMatchObject({ platform: 'native', mechanism: 'native.signal', thread: 'mqt_v_js', ts: '2025-12-15T12:00:00.000Z' });
    expect(c.exceptions[0]).toEqual({
      type: 'SIGSEGV',
      value: 'SEGV_MAPERR at 0x0',
      frames: [
        { function: '_ZN6hermes2vm7Runtime3runEv', module: 'libhermes.so', instruction_addr: '0x7a1b2c3d4e', in_app: false },
        { module: 'libreactnative.so', instruction_addr: '0x7a1b2c0000', in_app: false },
      ],
    });
  });
});

describe('encodeScope', () => {
  it('stays under the size cap by dropping the oldest breadcrumbs', () => {
    const crumbs = Array.from({ length: 30 }, (_, i) => ({ ts: 't', category: 'log', message: String(i).padEnd(4000, 'x') }));
    const s = JSON.parse(encodeScope({ release: 'r', crumbs })) as { release: string; crumbs: { message: string }[] };
    expect(JSON.stringify(s).length).toBeLessThanOrEqual(MAX_SCOPE_BYTES);
    expect(s.release).toBe('r');
    expect(s.crumbs.at(-1)!.message.startsWith('29')).toBe(true);
  });
});
