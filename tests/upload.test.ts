import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const up = require('../scripts/upload-sourcemap.js') as {
  plistVersion: (xml: string, env: Record<string, string>) => { version: string; build: string };
  releaseFor: (o: Record<string, string>, env: Record<string, string>) => string;
  main: (argv: string[], env: Record<string, string>, log?: (m: string) => void) => Promise<number>;
};

const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleShortVersionString</key>
  <string>$(MARKETING_VERSION)</string>
  <key>CFBundleVersion</key>
  <string>87</string>
</dict></plist>`;

describe('release', () => {
  it('reads Info.plist, expanding build settings', () => {
    expect(up.plistVersion(PLIST, { MARKETING_VERSION: '1.4.2' })).toEqual({ version: '1.4.2', build: '87' });
  });
  it('is version+build like the SDK, and ZEVSIGHT_RELEASE wins', () => {
    expect(up.releaseFor({ version: '1.4.2', build: '87' }, {})).toBe('1.4.2+87');
    expect(up.releaseFor({ version: '1.4.2', build: '87' }, { ZEVSIGHT_RELEASE: 'shop@2' })).toBe('shop@2');
  });
});

describe('main', () => {
  const dir = mkdtempSync(join(tmpdir(), 'zs-up-'));
  const map = join(dir, 'index.android.bundle.map');
  writeFileSync(map, JSON.stringify({ version: 3, sources: ['App.tsx'], names: [], mappings: 'AAAA' }));
  let close: (() => void) | undefined;
  afterEach(() => close?.());

  async function server(status: number[]) {
    const seen: { url: string; auth?: string; body: string }[] = [];
    const s = createServer((req: IncomingMessage, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        seen.push({ url: req.url!, auth: req.headers.authorization, body: gunzipSync(Buffer.concat(chunks)).toString() });
        const code = status.shift() ?? 201;
        res.writeHead(code, code === 429 ? { 'retry-after': '0' } : {});
        res.end(JSON.stringify(code === 201 ? { bytes: 70 } : { message: 'nope' }));
      });
    });
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    close = () => s.close();
    return { endpoint: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, seen };
  }
  const argv = ['--platform', 'android', '--file', 'index.android.bundle', '--map', map, '--version', '1.4.2', '--build', '87'];

  it('uploads the map for the release and platform', async () => {
    const { endpoint, seen } = await server([429, 201]);
    const logs: string[] = [];
    const code = await up.main(argv, { ZEVSIGHT_INGEST_KEY: 'zsi_test', ZEVSIGHT_ENDPOINT: endpoint }, (m) => logs.push(m));
    expect(code).toBe(0);
    expect(seen).toHaveLength(2);
    expect(seen[1]!.url).toBe('/v1/sourcemaps?release=1.4.2%2B87&file=index.android.bundle&dist=android');
    expect(seen[1]!.auth).toBe('Bearer zsi_test');
    expect(JSON.parse(seen[1]!.body).sources).toEqual(['App.tsx']);
    expect(logs.at(-1)).toContain('uploaded the source map for index.android.bundle (1.4.2+87, android');
  });

  it('never fails the build unless asked to', async () => {
    const logs: string[] = [];
    expect(await up.main(argv, {}, (m) => logs.push(m))).toBe(0);
    expect(logs[0]).toContain('ZEVSIGHT_INGEST_KEY is not set');
    expect(await up.main(argv, { ZEVSIGHT_INGEST_KEY: 'zsc_public' }, () => {})).toBe(0);
    expect(await up.main(argv, { ZEVSIGHT_FAIL_ON_ERROR: 'true' }, () => {})).toBe(1);
    const { endpoint } = await server([401]);
    expect(await up.main(argv, { ZEVSIGHT_INGEST_KEY: 'zsi_bad', ZEVSIGHT_ENDPOINT: endpoint, ZEVSIGHT_FAIL_ON_ERROR: 'true' }, () => {})).toBe(1);
  });

  it('skips quietly when there is no map (debug builds) or when turned off', async () => {
    expect(await up.main(['--map', join(dir, 'missing.map')], { ZEVSIGHT_INGEST_KEY: 'zsi_x' }, () => {})).toBe(0);
    expect(await up.main(argv, { ZEVSIGHT_SOURCEMAPS: 'false', ZEVSIGHT_FAIL_ON_ERROR: 'true' }, () => {})).toBe(0);
  });

  it('refuses plain http to anything but localhost', async () => {
    const logs: string[] = [];
    expect(await up.main(argv, { ZEVSIGHT_INGEST_KEY: 'zsi_x', ZEVSIGHT_ENDPOINT: 'http://ingest.example.com' }, (m) => logs.push(m))).toBe(0);
    expect(logs[0]).toContain('must use https://');
  });
});
