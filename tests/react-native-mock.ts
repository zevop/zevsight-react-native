// A stand-in for react-native in Node tests: what src/env.ts reads.
type Listener = (state: string) => void;
const listeners: Listener[] = [];

export const Platform = {
  OS: 'android' as 'ios' | 'android',
  Version: 34,
  constants: { Release: '14', Model: 'Pixel 8', Brand: 'google', Manufacturer: 'Google', reactNativeVersion: { major: 0, minor: 86, patch: 3 } } as Record<string, unknown>,
};
export const Dimensions = { get: () => ({ width: 411.4, height: 914.3, scale: 2.625 }) };
export const AppState = {
  addEventListener: (_: string, fn: Listener) => {
    listeners.push(fn);
    return { remove: () => listeners.splice(listeners.indexOf(fn), 1) };
  },
};
/** Tests: move the app to the background or foreground. */
export function _setAppState(state: string): void {
  for (const l of listeners) l(state);
}
