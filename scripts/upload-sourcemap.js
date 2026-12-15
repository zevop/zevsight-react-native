#!/usr/bin/env node
'use strict';
// Uploads the Hermes source map of a release bundle to ZevSight. Run by the
// Expo config plugin from the iOS bundle phase and the Android bundle task.
// It never fails the build unless ZEVSIGHT_FAIL_ON_ERROR=true.
//
//   upload-sourcemap.js --platform ios|android --file main.jsbundle --map <path>
//                       [--version 1.4.2 --build 87] [--plist <Info.plist>]
//
// Env: ZEVSIGHT_INGEST_KEY (zsi_…, required), ZEVSIGHT_RELEASE, ZEVSIGHT_DIST,
// ZEVSIGHT_ENDPOINT, ZEVSIGHT_SOURCEMAPS=false to skip.

const fs = require('fs');
const zlib = require('zlib');

const MAX_BYTES = 32 << 20;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) o[a.slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
  }
  return o;
}

/** $(VAR) and ${VAR} from the build settings, as Xcode expands them in Info.plist. */
function expand(v, env) {
  return v.replace(/\$[({]([A-Za-z0-9_]+)(?::[^)}]*)?[)}]/g, (_, k) => env[k] || '');
}

/** CFBundleShortVersionString and CFBundleVersion from an XML Info.plist. */
function plistVersion(xml, env) {
  const get = (k) => {
    const m = new RegExp(`<key>${k}</key>\\s*<string>([^<]*)</string>`).exec(xml);
    return m ? expand(m[1].trim(), env) : '';
  };
  return { version: get('CFBundleShortVersionString'), build: get('CFBundleVersion') };
}

/** The release the SDK reports by default: "<version>+<build>". */
function releaseFor(o, env) {
  if (env.ZEVSIGHT_RELEASE) return env.ZEVSIGHT_RELEASE.trim();
  let { version, build } = o;
  if ((!version || !build) && o.plist && fs.existsSync(o.plist)) {
    const p = plistVersion(fs.readFileSync(o.plist, 'utf8'), env);
    version = version || p.version;
    build = build || p.build;
  }
  version = version || env.MARKETING_VERSION;
  build = build || env.CURRENT_PROJECT_VERSION;
  if (!version) return '';
  return build ? `${version}+${build}` : version;
}

function endpointUrl(env) {
  const u = new URL('/v1/sourcemaps', (env.ZEVSIGHT_ENDPOINT || 'https://ingest.zevsight.com').replace(/\/+$/, '') + '/');
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOPBACK.has(u.hostname))) {
    throw new Error(`ZEVSIGHT_ENDPOINT must use https:// (http:// only for localhost), got ${u.origin}`);
  }
  return u;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function upload({ map, file, release, dist, key, url, fetchImpl = fetch, retries = 4, wait = sleep }) {
  const size = fs.statSync(map).size;
  if (size > MAX_BYTES) return { ok: false, error: `over 32 MiB (${Math.round(size / 1048576)} MiB)` };
  const body = zlib.gzipSync(fs.readFileSync(map));
  const u = new URL(url);
  u.searchParams.set('release', release);
  u.searchParams.set('file', file);
  if (dist) u.searchParams.set('dist', dist);
  let last = '';
  for (let attempt = 0; attempt <= retries; attempt++) {
    let res;
    try {
      res = await fetchImpl(u, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', 'content-encoding': 'gzip', 'user-agent': 'zevsight-react-native-build' },
        body,
        signal: AbortSignal.timeout(60_000),
      });
    } catch (e) {
      last = e && e.message ? e.message : String(e);
      await wait(Math.min(1000 * 2 ** attempt, 8000));
      continue;
    }
    let json = {};
    try {
      json = JSON.parse(await res.text());
    } catch {
      /* not JSON */
    }
    if (res.status === 201) return { ok: true, bytes: Number(json.bytes || size) };
    last = typeof json.message === 'string' ? json.message : `HTTP ${res.status}`;
    if (res.status === 429 || res.status === 408 || res.status >= 500) {
      const ra = Number(res.headers.get('retry-after'));
      await wait(ra > 0 ? Math.min(ra, 30) * 1000 : Math.min(1000 * 2 ** attempt, 8000));
      continue;
    }
    return { ok: false, error: last };
  }
  return { ok: false, error: last || 'no answer' };
}

async function main(argv, env, log = console.log) {
  const o = args(argv);
  const say = (m) => log(`[zevsight] ${m}`);
  if (env.ZEVSIGHT_SOURCEMAPS === 'false') return say('source maps off (ZEVSIGHT_SOURCEMAPS=false)'), 0;
  if (!o.map || !fs.existsSync(o.map)) return say(`no source map at ${o.map || '(none)'}, nothing to upload`), 0;
  const fail = (m) => {
    say(`${env.ZEVSIGHT_FAIL_ON_ERROR === 'true' ? 'error' : 'warning'}: ${m}`);
    return env.ZEVSIGHT_FAIL_ON_ERROR === 'true' ? 1 : 0;
  };
  const key = (env.ZEVSIGHT_INGEST_KEY || '').trim();
  if (!key) return fail('ZEVSIGHT_INGEST_KEY is not set, source map not uploaded. Stacks from this build stay minified.');
  if (key.startsWith('zsc_')) return fail('ZEVSIGHT_INGEST_KEY is a client key (zsc_). Uploads need an ingest token (zsi_).');
  const release = releaseFor(o, env);
  if (!release) return fail('no release: pass --version and --build, or set ZEVSIGHT_RELEASE.');
  const file = o.file || (o.platform === 'ios' ? 'main.jsbundle' : 'index.android.bundle');
  const dist = env.ZEVSIGHT_DIST || o.platform || '';
  let url;
  try {
    url = endpointUrl(env);
  } catch (e) {
    return fail(e.message);
  }
  const r = await upload({ map: o.map, file, release, dist, key, url });
  if (!r.ok) return fail(`source map for ${file} not uploaded: ${r.error}`);
  say(`uploaded the source map for ${file} (${release}, ${dist}, ${Math.round(r.bytes / 1024)} KiB)`);
  return 0;
}

module.exports = { args, expand, plistVersion, releaseFor, endpointUrl, upload, main };

if (require.main === module) {
  main(process.argv.slice(2), process.env).then(
    (code) => process.exit(code),
    (e) => {
      console.log(`[zevsight] warning: ${e && e.message ? e.message : e}`);
      process.exit(process.env.ZEVSIGHT_FAIL_ON_ERROR === 'true' ? 1 : 0);
    },
  );
}
