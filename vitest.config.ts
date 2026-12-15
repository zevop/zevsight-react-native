import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };

export default defineConfig({
  define: { __ZS_VERSION__: JSON.stringify(version) },
  resolve: {
    // react-native itself cannot load in Node: tests use a small stand-in.
    alias: { 'react-native': fileURLToPath(new URL('./tests/react-native-mock.ts', import.meta.url)) },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
