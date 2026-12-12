// Publishing format of the embedded map (embed/BRIDGE.md §發布): bundle_version, manifest, current.json,
// Ed25519 signatures, and the checks the app repeats on download. Pure functions plus a dist verifier.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, posix } from 'node:path';

export const SCHEMA_VERSION = 1;
export const BRIDGE_MAJOR = 1;
export const ENTRY = 'index.html';
export const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

// <bridge major>.<UTC YYYYMMDD>.<UTC HHMMSS as an integer> of the commit the bundle is built from:
// increases with every later commit, sorts as semver, and the date is readable.
export function bundleVersionFor(date, bridgeMajor = BRIDGE_MAJOR) {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) throw new Error(`bad date ${date}`);
  const p = n => String(n).padStart(2, '0');
  const ymd = `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}`;
  const hms = d.getUTCHours() * 10000 + d.getUTCMinutes() * 100 + d.getUTCSeconds();
  return `${bridgeMajor}.${ymd}.${hms}`;
}

export function compareVersions(a, b) {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  return 0;
}

// A manifest path is relative, POSIX, normalised, and stays inside the bundle directory.
export function assertSafePath(p) {
  const bad = why => { throw new Error(`unsafe path ${JSON.stringify(p)}: ${why}`); };
  if (typeof p !== 'string' || !p) bad('empty');
  if (p.startsWith('/') || /^[a-zA-Z]:/.test(p)) bad('absolute');
  if (p.includes('\\')) bad('backslash');
  if (/[\u0000-\u001f\u007f]/.test(p)) bad('control character');
  if (p.includes('%')) bad('percent-encoding');
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.' || seg === '..') bad(`segment "${seg}"`);
  }
  if (posix.normalize(p) !== p) bad('not normalised');
  return p;
}

export async function listFiles(dir, prefix = '') {
  const out = [];
  for (const entry of await readdir(join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...await listFiles(dir, rel));
    else if (entry.isFile()) out.push(rel);
    else throw new Error(`not a file or directory: ${rel}`);
  }
  return out.sort();
}

// Files of one bundle directory → manifest object (files sorted by path).
export async function buildManifest(bundleDir, { bundleVersion, engineVersion, publishedAt }) {
  if (!SEMVER.test(bundleVersion)) throw new Error(`bundle_version ${bundleVersion} is not semver x.y.z`);
  const files = [];
  for (const path of await listFiles(bundleDir)) {
    assertSafePath(path);
    const bytes = await readFile(join(bundleDir, path));
    files.push({ path, sha256: sha256(bytes), bytes: bytes.length });
  }
  if (!files.some(f => f.path === ENTRY)) throw new Error(`bundle has no ${ENTRY}`);
  return {
    schema_version: SCHEMA_VERSION,
    bundle_version: bundleVersion,
    engine_version: engineVersion,
    bridge_major: BRIDGE_MAJOR,
    entry: ENTRY,
    published_at: publishedAt,
    files,
  };
}

export const serialize = obj => Buffer.from(`${JSON.stringify(obj, null, 2)}\n`);
export const manifestName = bytes => `manifest.${sha256(bytes).slice(0, 12)}.json`;

// Public key id: first 8 bytes of SHA-256 of the raw 32-byte public key, hex.
export const keyIdFor = rawPublicKey => sha256(rawPublicKey).slice(0, 16);

export function rawPublicKey(keyObject) {
  return Buffer.from(keyObject.export({ format: 'jwk' }).x, 'base64url');
}

// Private key: PKCS#8 PEM (what keygen.mjs writes).
export function signManifest(manifestBytes, privateKeyPem) {
  const key = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error(`signing key is ${key.asymmetricKeyType}, expected ed25519`);
  const signature = sign(null, manifestBytes, key).toString('base64');
  return { signature, key_id: keyIdFor(rawPublicKey(createPublicKey(key))) };
}

export function publicKeyFromRaw(base64) {
  const raw = Buffer.from(base64, 'base64');
  if (raw.length !== 32) throw new Error('public key must be 32 raw bytes, base64');
  return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') }, format: 'jwk' });
}

export function verifySignature(manifestBytes, signatureB64, publicKeyB64) {
  return verify(null, manifestBytes, publicKeyFromRaw(publicKeyB64), Buffer.from(signatureB64, 'base64'));
}

export function currentFor(manifestBytes, signed) {
  return {
    schema_version: SCHEMA_VERSION,
    manifest: manifestName(manifestBytes),
    manifest_sha256: sha256(manifestBytes),
    signature: signed?.signature ?? null,
    key_id: signed?.key_id ?? null,
  };
}

// Everything the app checks, against a dist directory: current.json → manifest (name, sha256, signature when
// keys are given) → every file (path safety, sha256, size) and nothing unlisted in the bundle directory.
// publicKeys: { [key_id]: base64 raw key }. requireSignature: fail on an unsigned dist.
export async function verifyDist(dist, { publicKeys = {}, requireSignature = false } = {}) {
  const current = JSON.parse(await readFile(join(dist, 'current.json'), 'utf8'));
  if (current.schema_version !== SCHEMA_VERSION) throw new Error(`current.json schema_version ${current.schema_version}`);
  if (!/^manifest\.[0-9a-f]{12}\.json$/.test(current.manifest)) throw new Error(`bad manifest name ${current.manifest}`);
  const manifestBytes = await readFile(join(dist, current.manifest));
  if (sha256(manifestBytes) !== current.manifest_sha256) throw new Error('manifest sha256 does not match current.json');
  if (manifestName(manifestBytes) !== current.manifest) throw new Error('manifest file name does not match its hash');
  let signature = 'unsigned';
  if (current.signature) {
    const key = publicKeys[current.key_id];
    if (key) {
      if (!verifySignature(manifestBytes, current.signature, key)) throw new Error(`signature does not verify with key ${current.key_id}`);
      signature = `verified (key ${current.key_id})`;
    } else if (requireSignature) throw new Error(`no public key for key_id ${current.key_id}`);
    else signature = `present, not checked (key ${current.key_id})`;
  } else if (requireSignature) throw new Error('dist is unsigned');
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (manifest.schema_version !== SCHEMA_VERSION) throw new Error(`manifest schema_version ${manifest.schema_version}`);
  if (!SEMVER.test(manifest.bundle_version)) throw new Error(`bundle_version ${manifest.bundle_version}`);
  if (manifest.bridge_major !== BRIDGE_MAJOR) throw new Error(`bridge_major ${manifest.bridge_major}`);
  const bundleDir = join(dist, 'bundles', manifest.bundle_version);
  const listed = new Set();
  let bytes = 0;
  for (const f of manifest.files) {
    assertSafePath(f.path);
    if (listed.has(f.path)) throw new Error(`duplicate path ${f.path}`);
    listed.add(f.path);
    const data = await readFile(join(bundleDir, f.path));
    if (data.length !== f.bytes) throw new Error(`${f.path}: ${data.length} bytes, manifest says ${f.bytes}`);
    if (sha256(data) !== f.sha256) throw new Error(`${f.path}: sha256 mismatch`);
    bytes += data.length;
  }
  if (!listed.has(manifest.entry)) throw new Error(`entry ${manifest.entry} is not listed`);
  const extra = (await listFiles(bundleDir)).filter(p => !listed.has(p));
  if (extra.length) throw new Error(`files not in the manifest: ${extra.join(', ')}`);
  await stat(bundleDir);
  return { bundleVersion: manifest.bundle_version, engineVersion: manifest.engine_version, files: manifest.files.length, bytes, signature, manifest: current.manifest };
}
