import { describe, expect, it } from 'vitest';
import { defaultInApp, parseStack, toExceptions } from '../src/stack';

// What Hermes prints in a release build: bytecode offsets in the bundle.
const HERMES_RELEASE = `TypeError: Cannot read property 'total' of undefined
    at checkout (address at index.android.bundle:1:93212)
    at onPress (address at index.android.bundle:1:94001)
    at anonymous (native)
    at _performTransitionSideEffects (address at index.android.bundle:1:388120)`;

// Development: the Metro bundle URL.
const HERMES_DEV = `Error: boom
    at checkout (http://10.0.2.2:8081/index.bundle//&platform=android&dev=true:120:9)
    at ?anon_0_ (http://10.0.2.2:8081/index.bundle//&platform=android&dev=true:130:3)`;

describe('parseStack', () => {
  it('reads Hermes release frames as 1-based columns and skips native ones', () => {
    const f = parseStack(HERMES_RELEASE, defaultInApp);
    expect(f).toEqual([
      { function: 'checkout', file: 'index.android.bundle', line: 1, column: 93213, in_app: true },
      { function: 'onPress', file: 'index.android.bundle', line: 1, column: 94002, in_app: true },
      { function: '_performTransitionSideEffects', file: 'index.android.bundle', line: 1, column: 388121, in_app: true },
    ]);
  });

  it('reads Metro development frames', () => {
    const f = parseStack(HERMES_DEV, defaultInApp);
    expect(f[0]).toMatchObject({ function: 'checkout', line: 120, column: 9, in_app: true });
    expect(f).toHaveLength(2);
  });

  it('iOS bundle, JSC format', () => {
    expect(parseStack('pay@main.jsbundle:1:5000', defaultInApp)).toEqual([{ function: 'pay', file: 'main.jsbundle', line: 1, column: 5000, in_app: true }]);
  });

  it('follows causes', () => {
    const e = new Error('outer', { cause: new TypeError('inner') });
    expect(toExceptions(e, defaultInApp).map((x) => x.type)).toEqual(['Error', 'TypeError']);
    expect(toExceptions('just a string', defaultInApp, 'UnhandledRejection')).toEqual([{ type: 'UnhandledRejection', value: 'just a string' }]);
  });
});
