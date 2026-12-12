// Uploads a built, signed dist to R2 (CI only: .github/workflows/embed-publish.yml). Order is what keeps the CDN
// consistent for an app that reads it at any moment: bundle files → manifest → current.json last.
// The embed has its own bucket (ntutbox-map-embed, served at https://map-embed.ntutbox.com/): R2 tokens are scoped
// to buckets, not prefixes, so in a shared bucket any other leaked token could rewrite the page the app runs.
//   node embed/scripts/publish.mjs [dist] [--dry-run]
// Env: R2_BUCKET, CLOUDFLARE_ACCOUNT_ID, R2_S3_ACCESS_KEY_ID, R2_S3_SECRET_ACCESS_KEY, MAP_EMBED_PUBLIC_KEY.
// Uses the aws CLI against the R2 S3 endpoint. Bundle files and manifests are immutable: an object that already
// exists is skipped when its recorded sha256 matches, and the run stops when it does not (version collision).
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareVersions, keyIdFor, publicKeyFromRaw, rawPublicKey, sha256, verifyDist } from './manifest.mjs';

const PREFIX = 'v1'; // keys v1/current.json, v1/manifest.*.json, v1/bundles/…
const IMMUTABLE = 'public, max-age=31536000, immutable';
const POINTER = 'public, max-age=300';
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
};

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const dist = resolve(args.find(a => !a.startsWith('--')) ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist'));
const env = name => process.env[name] || (dryRun ? `<${name}>` : (() => { throw new Error(`${name} is not set`); })());

const publicKeys = {};
for (const k of (process.env.MAP_EMBED_PUBLIC_KEY || '').split(',').map(s => s.trim()).filter(Boolean)) {
  publicKeys[keyIdFor(rawPublicKey(publicKeyFromRaw(k)))] = k;
}
// The CDN only ever gets a dist whose signature verifies with a key the app knows.
const checked = await verifyDist(dist, { publicKeys, requireSignature: true });
const current = JSON.parse(await readFile(join(dist, 'current.json'), 'utf8'));
const manifest = JSON.parse(await readFile(join(dist, current.manifest), 'utf8'));

const bucket = env('R2_BUCKET');
// Never into a shared bucket by a misconfigured variable.
if (!dryRun && bucket !== 'ntutbox-map-embed') throw new Error(`R2_BUCKET is ${bucket}; the embed publishes only to ntutbox-map-embed`);
const awsEnv = {
  ...process.env,
  AWS_ACCESS_KEY_ID: env('R2_S3_ACCESS_KEY_ID'),
  AWS_SECRET_ACCESS_KEY: env('R2_S3_SECRET_ACCESS_KEY'),
  AWS_DEFAULT_REGION: 'auto',
};
const endpoint = `https://${env('CLOUDFLARE_ACCOUNT_ID')}.r2.cloudflarestorage.com`;
const aws = (...a) => execFileSync('aws', ['--endpoint-url', endpoint, 's3api', ...a, '--output', 'json'], { env: awsEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function remoteSha(key) {
  try {
    return JSON.parse(aws('head-object', '--bucket', bucket, '--key', key)).Metadata?.sha256 ?? '';
  } catch (err) {
    if (/Not Found|404|NoSuchKey/.test(String(err.stderr || err.message))) return null;
    throw err;
  }
}

async function put(localPath, key, { cacheControl, immutable }) {
  const body = await readFile(localPath);
  const hash = sha256(body);
  if (dryRun) { console.log(`[dry-run] put ${key} (${body.length} bytes, ${cacheControl})`); return; }
  if (immutable) {
    const existing = remoteSha(key);
    if (existing === hash) { console.log(`skip ${key} (already there)`); return; }
    if (existing !== null) throw new Error(`${key} exists with different content (sha256 ${existing || 'unknown'}); refusing to overwrite an immutable object`);
  }
  aws('put-object', '--bucket', bucket, '--key', key, '--body', localPath, '--content-type', TYPES[extname(key)] ?? 'application/octet-stream',
    '--cache-control', cacheControl, '--metadata', `sha256=${hash}`);
  console.log(`put ${key}`);
}

// Never move the pointer backwards: re-running the workflow on an older commit must not point the app at an older
// bundle than the one already published (the app also refuses downgrades, but the CDN should not offer one).
async function remoteText(key) {
  const dir = await mkdtemp(join(tmpdir(), 'embed-remote-'));
  try {
    aws('get-object', '--bucket', bucket, '--key', key, join(dir, 'body'));
    return await readFile(join(dir, 'body'), 'utf8');
  } catch (err) {
    if (/NoSuchKey|Not Found|404/.test(String(err.stderr || err.message))) return null;
    throw err;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const version = manifest.bundle_version;
if (dryRun && !process.env.R2_BUCKET) {
  console.log('[dry-run] no R2 credentials: skipping the published-version check');
} else {
  const live = await remoteText(`${PREFIX}/current.json`);
  if (live) {
    const liveManifest = JSON.parse(await remoteText(`${PREFIX}/${JSON.parse(live).manifest}`) ?? '{}');
    const liveVersion = liveManifest.bundle_version;
    if (liveVersion && compareVersions(liveVersion, version) > 0) {
      throw new Error(`the CDN already serves ${liveVersion}, newer than ${version}; refusing to move current.json back`);
    }
    console.log(`published now: ${liveVersion ?? 'unknown'}; publishing ${version}`);
  } else console.log(`nothing published yet; publishing ${version}`);
}

for (const f of manifest.files) {
  await put(join(dist, 'bundles', version, f.path), `${PREFIX}/bundles/${version}/${f.path}`, { cacheControl: IMMUTABLE, immutable: true });
}
await put(join(dist, current.manifest), `${PREFIX}/${current.manifest}`, { cacheControl: IMMUTABLE, immutable: true });
await put(join(dist, 'current.json'), `${PREFIX}/current.json`, { cacheControl: POINTER, immutable: false });
console.log(`${dryRun ? '[dry-run] ' : ''}published ${version} (${checked.files} files, signature ${checked.signature})`);
