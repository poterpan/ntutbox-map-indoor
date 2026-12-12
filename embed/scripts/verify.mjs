// Checks a built dist the way the app does: node embed/scripts/verify.mjs [dist] [--require-signature]
// Public keys: MAP_EMBED_PUBLIC_KEY (base64 raw 32 bytes; comma-separate several), matched by key_id.
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keyIdFor, publicKeyFromRaw, rawPublicKey, verifyDist } from './manifest.mjs';

const args = process.argv.slice(2);
const dist = resolve(args.find(a => !a.startsWith('--')) ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist'));
const publicKeys = {};
for (const k of (process.env.MAP_EMBED_PUBLIC_KEY || '').split(',').map(s => s.trim()).filter(Boolean)) {
  publicKeys[keyIdFor(rawPublicKey(publicKeyFromRaw(k)))] = k;
}
try {
  const r = await verifyDist(dist, { publicKeys, requireSignature: args.includes('--require-signature') });
  console.log(`OK ${r.bundleVersion} (engine ${r.engineVersion}): ${r.files} files, ${r.bytes} bytes match ${r.manifest}; signature ${r.signature}`);
} catch (err) {
  console.error(`FAIL ${dist}: ${err.message}`);
  process.exit(1);
}
