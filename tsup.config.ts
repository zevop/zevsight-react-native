import { readFileSync, writeFileSync } from 'node:fs';
import { defineConfig } from 'tsup';

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  outExtension: ({ format }) => ({ js: format === 'esm' ? '.mjs' : '.js' }),
  dts: true,
  clean: true,
  sourcemap: true,
  treeshake: true,
  target: 'es2020',
  // Resolved by Metro in the app; optional ones are required inside try.
  external: ['react', 'react-native', '@react-native-async-storage/async-storage', 'expo-application'],
  define: { __ZS_VERSION__: JSON.stringify(version) },
  // esbuild turns require() in an ES module into its __require helper.
  // Metro only bundles modules it sees as literal require("…") calls, so
  // the CommonJS build (the one Metro loads) gets them back.
  async onSuccess() {
    const f = 'dist/index.js';
    writeFileSync(f, readFileSync(f, 'utf8').replace(/__require\((["'])/g, 'require($1'));
  },
});
