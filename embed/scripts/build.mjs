// Builds the embedded map into embed/dist/ in the CDN layout (embed/BRIDGE.md §發布):
//   dist/bundles/<bundle_version>/…   the page (Vite build of embed/)
//   dist/manifest.<sha12>.json        every file's sha256 and size
//   dist/current.json                 points at the manifest; signed when MAP_EMBED_SIGNING_KEY is set
// Without the key the dist is unsigned (current.json signature/key_id null, plus an UNSIGNED file): fine for local
// testing and for the copy built into the app, never for the CDN (publish.mjs refuses it).
//   node embed/scripts/build.mjs            EMBED_BUNDLE_VERSION=1.20261211.93000 overrides the version
import { execFileSync } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { buildManifest, bundleVersionFor, currentFor, manifestName, serialize, signManifest, SEMVER } from './manifest.mjs';

const EMBED = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(EMBED, '..');
const DIST = join(EMBED, 'dist');

const git = (...args) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8' }).trim();
const engineVersion = JSON.parse(await readFile(join(REPO, 'package.json'), 'utf8')).version;
const bundleVersion = process.env.EMBED_BUNDLE_VERSION || bundleVersionFor(git('log', '-1', '--format=%cI', 'HEAD'));
if (!SEMVER.test(bundleVersion)) throw new Error(`EMBED_BUNDLE_VERSION ${bundleVersion} is not x.y.z`);
const dirty = git('status', '--porcelain', '--', 'embed', 'src', 'package.json', 'package-lock.json') !== '';
if (dirty) console.warn('warning: embed/ or src/ has uncommitted changes; bundle_version still names the last commit');

await rm(DIST, { recursive: true, force: true });
const bundleDir = join(DIST, 'bundles', bundleVersion);
await build({
  configFile: false,
  root: EMBED,
  base: './',
  logLevel: 'warn',
  define: {
    __EMBED_BUNDLE_VERSION__: JSON.stringify(bundleVersion),
    __EMBED_ENGINE_VERSION__: JSON.stringify(engineVersion),
  },
  resolve: {
    dedupe: ['three'],
    // No 3D models in the app (the viewer imports the loader lazily, only for options.models).
    alias: [{ find: 'three/addons/loaders/GLTFLoader.js', replacement: join(EMBED, 'src', 'no-gltf.js') }],
  },
  build: {
    outDir: bundleDir,
    emptyOutDir: true,
    target: 'safari18',
    assetsInlineLimit: 0,
    modulePreload: false,
    reportCompressedSize: false,
  },
});

const manifest = await buildManifest(bundleDir, { bundleVersion, engineVersion, publishedAt: new Date().toISOString() });
const manifestBytes = serialize(manifest);
const key = process.env.MAP_EMBED_SIGNING_KEY;
const signed = key ? signManifest(manifestBytes, key) : null;
await writeFile(join(DIST, manifestName(manifestBytes)), manifestBytes);
await writeFile(join(DIST, 'current.json'), serialize(currentFor(manifestBytes, signed)));
if (!signed) await writeFile(join(DIST, 'UNSIGNED'), 'Built without MAP_EMBED_SIGNING_KEY: for local use and the app\'s built-in copy only.\n');

const bytes = manifest.files.reduce((n, f) => n + f.bytes, 0);
console.log(`embed ${bundleVersion} (engine ${engineVersion}): ${manifest.files.length} files, ${(bytes / 1024).toFixed(0)} KB, `
  + `${signed ? `signed with key ${signed.key_id}` : 'UNSIGNED'} -> ${DIST}`);
