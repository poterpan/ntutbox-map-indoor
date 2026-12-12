import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertSafePath, buildManifest, bundleVersionFor, compareVersions, currentFor, keyIdFor, manifestName, rawPublicKey,
  serialize, sha256, signManifest, verifyDist, verifySignature,
} from '../embed/scripts/manifest.mjs';

test('bundle_version: bridge major, UTC date, UTC time; increases with the commit time', () => {
  assert.equal(bundleVersionFor('2026-12-11T05:03:09Z'), '1.20261211.50309');
  assert.equal(bundleVersionFor('2026-12-11T00:00:00+08:00'), '1.20261210.160000');
  assert.equal(bundleVersionFor('2026-01-02T00:00:07Z'), '1.20260102.7');
  const times = ['2026-12-11T00:00:00Z', '2026-12-11T00:00:01Z', '2026-12-11T09:59:59Z', '2026-12-11T10:00:00Z', '2026-12-12T00:00:00Z', '2027-01-01T00:00:00Z'];
  const versions = times.map(t => bundleVersionFor(t));
  for (let i = 1; i < versions.length; i++) assert.equal(compareVersions(versions[i - 1], versions[i]), -1, `${versions[i - 1]} < ${versions[i]}`);
  assert.throws(() => bundleVersionFor('not a date'));
});

test('manifest paths: relative, normalised, inside the bundle', () => {
  for (const ok of ['index.html', 'assets/index-abc.js', 'a/b/c.css']) assert.equal(assertSafePath(ok), ok);
  for (const bad of ['', '/etc/passwd', '../x', 'a/../b', 'a/./b', './a', 'a//b', 'a/', 'a\\b', 'C:/x', '%2e%2e/x', 'a\u0000b', '..']) {
    assert.throws(() => assertSafePath(bad), /unsafe path/, JSON.stringify(bad));
  }
});

async function makeBundle() {
  const dist = await mkdtemp(join(tmpdir(), 'embed-dist-'));
  const dir = join(dist, 'bundles', '1.20261211.50309');
  await mkdir(join(dir, 'assets'), { recursive: true });
  await writeFile(join(dir, 'index.html'), '<!doctype html><div id="map"></div>');
  await writeFile(join(dir, 'assets', 'index-1.js'), 'console.log(1)');
  return { dist, dir };
}

test('buildManifest lists every file with sha256 and size, sorted', async () => {
  const { dist, dir } = await makeBundle();
  try {
    const m = await buildManifest(dir, { bundleVersion: '1.20261211.50309', engineVersion: '0.13.0', publishedAt: '2026-12-11T05:03:09.000Z' });
    assert.deepEqual(Object.keys(m), ['schema_version', 'bundle_version', 'engine_version', 'bridge_major', 'entry', 'published_at', 'files']);
    assert.equal(m.bridge_major, 1);
    assert.equal(m.entry, 'index.html');
    assert.deepEqual(m.files.map(f => f.path), ['assets/index-1.js', 'index.html']);
    assert.equal(m.files[0].sha256, sha256(Buffer.from('console.log(1)')));
    assert.equal(m.files[0].bytes, 14);
    await assert.rejects(buildManifest(dir, { bundleVersion: '1.2', engineVersion: '0', publishedAt: '' }), /semver/);
    await rm(join(dir, 'index.html'));
    await assert.rejects(buildManifest(dir, { bundleVersion: '1.2.3', engineVersion: '0', publishedAt: '' }), /no index.html/);
  } finally {
    await rm(dist, { recursive: true, force: true });
  }
});

test('Ed25519: signature over the manifest bytes, key_id from the raw public key', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const raw = rawPublicKey(publicKey);
  assert.equal(raw.length, 32);
  const bytes = serialize({ hello: 'world' });
  const signed = signManifest(bytes, pem);
  assert.equal(signed.key_id, keyIdFor(raw));
  assert.match(signed.key_id, /^[0-9a-f]{16}$/);
  assert.ok(verifySignature(bytes, signed.signature, raw.toString('base64')));
  assert.ok(!verifySignature(serialize({ hello: 'World' }), signed.signature, raw.toString('base64')));
  const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.throws(() => signManifest(bytes, rsa), /expected ed25519/);
});

async function writeDist(dist, dir, { pem, mutate } = {}) {
  const manifest = await buildManifest(dir, { bundleVersion: '1.20261211.50309', engineVersion: '0.13.0', publishedAt: '2026-12-11T05:03:09.000Z' });
  mutate?.(manifest);
  const bytes = serialize(manifest);
  await writeFile(join(dist, manifestName(bytes)), bytes);
  await writeFile(join(dist, 'current.json'), serialize(currentFor(bytes, pem ? signManifest(bytes, pem) : null)));
}

test('verifyDist accepts a consistent dist and catches every mismatch the app would', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const raw = rawPublicKey(publicKey).toString('base64');
  const keys = { [keyIdFor(rawPublicKey(publicKey))]: raw };
  const { dist, dir } = await makeBundle();
  try {
    await writeDist(dist, dir, { pem });
    const ok = await verifyDist(dist, { publicKeys: keys, requireSignature: true });
    assert.equal(ok.files, 2);
    assert.match(ok.signature, /^verified/);

    const other = rawPublicKey(generateKeyPairSync('ed25519').publicKey).toString('base64');
    await assert.rejects(verifyDist(dist, { publicKeys: { [Object.keys(keys)[0]]: other } }), /signature does not verify/);
    await assert.rejects(verifyDist(dist, { publicKeys: {}, requireSignature: true }), /no public key/);

    const current = JSON.parse(await readFile(join(dist, 'current.json'), 'utf8'));
    await writeFile(join(dist, 'current.json'), serialize({ ...current, manifest_sha256: '0'.repeat(64) }));
    await assert.rejects(verifyDist(dist), /manifest sha256/);
    await writeFile(join(dist, 'current.json'), serialize(current));

    await writeFile(join(dir, 'assets', 'index-1.js'), 'console.log(2)');
    await assert.rejects(verifyDist(dist), /sha256 mismatch/);
    await writeFile(join(dir, 'assets', 'index-1.js'), 'console.log(1)');

    await writeFile(join(dir, 'extra.js'), 'x');
    await assert.rejects(verifyDist(dist), /not in the manifest: extra.js/);
    await rm(join(dir, 'extra.js'));

    await writeDist(dist, dir, { mutate: m => { m.files[0].path = '../outside.js'; } });
    await assert.rejects(verifyDist(dist), /unsafe path/);
    await writeDist(dist, dir, { mutate: m => { m.files[0].path = '/abs/index-1.js'; } });
    await assert.rejects(verifyDist(dist), /unsafe path/);

    await writeDist(dist, dir);
    await assert.rejects(verifyDist(dist, { requireSignature: true }), /unsigned/);
    assert.equal((await verifyDist(dist)).signature, 'unsigned');
  } finally {
    await rm(dist, { recursive: true, force: true });
  }
});

test('the npm package does not ship the embed page', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(pkg.files.every(f => f !== 'embed' && !f.startsWith('embed/')), JSON.stringify(pkg.files));
});
