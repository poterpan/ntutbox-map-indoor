// One-time: creates the Ed25519 signing key pair for the embedded map.
//   node embed/scripts/keygen.mjs --out ~/Secrets/map-embed-signing.pem
// The private key (PKCS#8 PEM, mode 600) goes only to --out, which must be outside this repository and must not
// exist yet. Prints the public key (base64 of the raw 32 bytes, what the app embeds) and its key_id.
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keyIdFor, rawPublicKey } from './manifest.mjs';

const args = process.argv.slice(2);
const i = args.indexOf('--out');
if (i < 0 || !args[i + 1]) {
  console.error('usage: node embed/scripts/keygen.mjs --out <path outside the repo>');
  process.exit(2);
}
const out = resolve(args[i + 1].replace(/^~(?=$|\/)/, process.env.HOME));
const here = dirname(fileURLToPath(import.meta.url));
const repo = realpathSync(execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: here, encoding: 'utf8' }).trim());
const outDir = realpathSync(dirname(out));
if (outDir === repo || outDir.startsWith(repo + sep)) {
  console.error(`refusing to write a private key inside the repository (${repo})`);
  process.exit(1);
}
if (existsSync(out)) {
  console.error(`${out} already exists; not overwriting a key`);
  process.exit(1);
}
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
await writeFile(out, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
const raw = rawPublicKey(publicKey);
console.log(`private key: ${out} (keep it there; it goes into the GitHub secret MAP_EMBED_SIGNING_KEY only)`);
console.log(`public key (base64, raw 32 bytes): ${raw.toString('base64')}`);
console.log(`key_id: ${keyIdFor(raw)}`);
