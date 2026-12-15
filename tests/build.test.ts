import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Metro bundles optional modules only from literal require("…") calls.
describe.runIf(existsSync('dist/index.js'))('the build Metro loads', () => {
  it('requires the optional modules literally', () => {
    const js = readFileSync('dist/index.js', 'utf8');
    expect(js).toContain('require("expo-application")');
    expect(js).toContain('require("@react-native-async-storage/async-storage")');
    expect(js).not.toMatch(/__require\(["']/);
  });
});
