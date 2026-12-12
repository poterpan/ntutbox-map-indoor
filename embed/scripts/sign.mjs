// Signs a built dist (embed/scripts/build.mjs) in place: Ed25519 over the manifest's bytes, written into
// current.json (signature, key_id); removes the UNSIGNED marker. Only node:crypto and node:fs run while the key is
// in the environment: no build tool or dependency code.
//   MAP_EMBED_SIGNING_KEY="$(cat key.pem)" node embed/scripts/sign.mjs [dist]
import { readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { currentFor, manifestName, serialize, sha256, signManifest } from './manifest.mjs';

const dist = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist'));
const key = process.env.MAP_EMBED_SIGNING_KEY;
if (!key) { console.error('MAP_EMBED_SIGNING_KEY is not set'); process.exit(1); }
const current = JSON.parse(await readFile(join(dist, 'current.json'), 'utf8'));
const manifestBytes = await readFile(join(dist, current.manifest));
if (sha256(manifestBytes) !== current.manifest_sha256 || manifestName(manifestBytes) !== current.manifest) {
  console.error('current.json does not match its manifest; rebuild before signing');
  process.exit(1);
}
const signed = signManifest(manifestBytes, key);
await writeFile(join(dist, 'current.json'), serialize(currentFor(manifestBytes, signed)));
await rm(join(dist, 'UNSIGNED'), { force: true });
console.log(`signed ${current.manifest} with key ${signed.key_id}`);
