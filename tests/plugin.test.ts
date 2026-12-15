import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const plugin = require('../plugin/withZevSight.js') as {
  withIosUpload: (s: string) => string;
  withGradleUpload: (s: string) => string;
};

// The phase Expo prebuild writes (SDK 54), shortened.
const EXPO_PHASE = `if [[ -f "$PODS_ROOT/../.xcode.env" ]]; then
  source "$PODS_ROOT/../.xcode.env"
fi
if [[ -z "$BUNDLE_COMMAND" ]]; then
  export BUNDLE_COMMAND="export:embed"
fi
\`"$NODE_BINARY" --print "require('path').dirname(require.resolve('react-native/package.json')) + '/scripts/react-native-xcode.sh'"\`
`;

describe('iOS bundle phase', () => {
  it('turns the source map on before bundling and uploads after, once', () => {
    const s = plugin.withIosUpload(EXPO_PHASE);
    expect(s.indexOf('export SOURCEMAP_FILE=')).toBeLessThan(s.indexOf('react-native-xcode.sh'));
    expect(s.indexOf('upload-sourcemap.js')).toBeGreaterThan(s.indexOf('react-native-xcode.sh'));
    expect(plugin.withIosUpload(s)).toBe(s);
  });

  it("keeps the bundle step's exit status and only uploads after it succeeds", () => {
    const dir = mkdtempSync(join(tmpdir(), 'zs-phase-'));
    const run = (bundle: string) => {
      // Stand-ins for react-native-xcode.sh and node.
      const script = plugin
        .withIosUpload(`${bundle}\n`)
        .replace(/^ {2}"\$NODE_BINARY" .*? \|\|/m, '  echo uploaded >> "$OUT" ||');
      const f = join(dir, `phase-${Math.random()}.sh`);
      writeFileSync(f, script);
      const out = join(dir, `out-${Math.random()}`);
      writeFileSync(out, '');
      try {
        execFileSync('/bin/sh', [f], { env: { ...process.env, OUT: out, DERIVED_FILE_DIR: dir, NODE_BINARY: 'node' } });
        return { code: 0, out: require('node:fs').readFileSync(out, 'utf8') };
      } catch (e) {
        return { code: (e as { status: number }).status, out: require('node:fs').readFileSync(out, 'utf8') };
      }
    };
    expect(run('true')).toEqual({ code: 0, out: 'uploaded\n' });
    expect(run('false')).toEqual({ code: 1, out: '' });
  });
});

describe('Android build.gradle', () => {
  it('applies zevsight.gradle once', () => {
    const g = 'apply plugin: "com.android.application"\n\nandroid {\n}\n';
    const once = plugin.withGradleUpload(g);
    expect(once).toContain("require.resolve('@zevsight/react-native/zevsight.gradle')");
    expect(plugin.withGradleUpload(once)).toBe(once);
  });
});

describe('package', () => {
  it('lets Expo, Gradle and Xcode resolve the plugin, script and gradle file', () => {
    for (const p of ['app.plugin.js', 'scripts/upload-sourcemap.js', 'zevsight.gradle']) {
      expect(require.resolve(`@zevsight/react-native/${p}`)).toContain(p);
    }
  });
});
