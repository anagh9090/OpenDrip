#!/usr/bin/env node
/**
 * Build a single-file OpenDrip executable for the current platform using
 * Node.js Single Executable Applications (SEA).
 *
 *   1. Embeds every file in public/ into the bundle (the binary serves the
 *      dashboard and landing page without needing any files on disk).
 *   2. Bundles the server + CLI into one CommonJS file with esbuild.
 *   3. Generates the SEA blob and injects it into a copy of the running Node
 *      binary with postject.
 *
 * Usage: node scripts/build-sea.mjs   (or: npm run build:sea)
 * Output: dist/opendrip-<platform>-<arch>[.exe]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
import { inject } from 'postject';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const BUILD_DIR = path.join(ROOT, 'build');
const DIST_DIR = path.join(ROOT, 'dist');
const SENTINEL_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

function platformName() {
  if (process.platform === 'darwin') return 'macos';
  if (process.platform === 'win32') return 'windows';
  return process.platform;
}

function collectAssets(dir, base = dir, out = {}) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectAssets(abs, base, out);
    } else if (entry.isFile()) {
      const rel = path.relative(base, abs).split(path.sep).join('/');
      out[rel] = { b64: fs.readFileSync(abs).toString('base64') };
    }
  }
  return out;
}

const virtualAssetsPlugin = (assets) => ({
  name: 'opendrip-embedded-assets',
  setup(b) {
    b.onResolve({ filter: /^virtual:embedded-assets$/ }, () => ({ path: 'embedded-assets', namespace: 'opendrip-virtual' }));
    b.onLoad({ filter: /.*/, namespace: 'opendrip-virtual' }, () => ({
      contents: `export const EMBEDDED_ASSETS = ${JSON.stringify(assets)};\n`,
      loader: 'js',
    }));
  },
});

async function main() {
  const outName = `opendrip-${platformName()}-${process.arch}${process.platform === 'win32' ? '.exe' : ''}`;
  const outFile = path.join(DIST_DIR, outName);
  fs.mkdirSync(BUILD_DIR, { recursive: true });
  fs.mkdirSync(DIST_DIR, { recursive: true });

  // 1. Collect web assets.
  const assets = collectAssets(PUBLIC_DIR);
  const assetNames = Object.keys(assets);
  console.log(`[build] embedding ${assetNames.length} web assets (${assetNames.join(', ')})`);

  // 2. Bundle the server + CLI.
  const bundleFile = path.join(BUILD_DIR, 'opendrip.cjs');
  await build({
    entryPoints: [path.join(ROOT, 'server', 'sea-entry.js')],
    outfile: bundleFile,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    define: {
      __OPENDRIP_VERSION__: JSON.stringify(pkg.version),
    },
    plugins: [virtualAssetsPlugin(assets)],
    logLevel: 'warning',
    legalComments: 'none',
  });
  const bundleKb = (fs.statSync(bundleFile).size / 1024).toFixed(0);
  console.log(`[build] bundled server + CLI → ${path.relative(ROOT, bundleFile)} (${bundleKb} KB)`);

  // 3. Generate the SEA preparation blob.
  const blobFile = path.join(BUILD_DIR, 'sea-prep.blob');
  const seaConfigFile = path.join(BUILD_DIR, 'sea-config.json');
  fs.writeFileSync(
    seaConfigFile,
    JSON.stringify(
      {
        main: bundleFile,
        output: blobFile,
        disableExperimentalSEAWarning: true,
        useSnapshot: false,
        useCodeCache: false,
      },
      null,
      2,
    ),
  );
  execFileSync(process.execPath, ['--experimental-sea-config', seaConfigFile], { stdio: 'inherit' });

  // 4. Copy the Node binary and inject the blob.
  fs.copyFileSync(process.execPath, outFile);
  fs.chmodSync(outFile, 0o755);
  if (process.platform === 'darwin') {
    try {
      execFileSync('codesign', ['--remove-signature', outFile], { stdio: 'ignore' });
    } catch {
      /* unsigned node binaries have no signature to remove */
    }
  }
  const blob = fs.readFileSync(blobFile);
  await inject(outFile, 'NODE_SEA_BLOB', blob, {
    sentinelFuse: SENTINEL_FUSE,
    ...(process.platform === 'darwin' ? { machoSegmentName: 'NODE_SEA' } : {}),
    overwrite: true,
  });
  if (process.platform === 'darwin') {
    execFileSync('codesign', ['--sign', '-', outFile], { stdio: 'inherit' });
  }

  const sizeMb = (fs.statSync(outFile).size / (1024 * 1024)).toFixed(1);
  console.log(`[build] ✓ ${path.relative(ROOT, outFile)} (${sizeMb} MB)`);
}

main().catch((err) => {
  console.error('[build] failed:', err?.message || err);
  process.exit(1);
});
