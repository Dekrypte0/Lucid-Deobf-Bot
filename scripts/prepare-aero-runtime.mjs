/**
 * prepare-aero-runtime.mjs - place the local Luau/Lune runtimes where the
 * vendored Aero engines expect them (gitignored paths only).
 *
 * Windows: decompresses vendor/aero/_rt/*.xz (Aero's Windows runtimes) into
 *   var/_aero_rt_win/ and copies them to every engine bin directory.
 * POSIX: links the repo's own bin/luau (+ luau-ast) into vendor/bin and the
 *   lord engine bin directory.
 *
 * Safe to run repeatedly; invoked by the JS adapters on first use, and can
 * also be run manually: node scripts/prepare-aero-runtime.mjs
 */
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findPython } from '../src/py-vendor.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const HELPER = path.join(ROOT, 'vendor', 'aero_runtime.py');

const py = findPython();
if (!py) {
  console.error('[prepare-aero-runtime] no python3 interpreter found on host');
  process.exit(1);
}
const r = spawnSync(py, ['-B', HELPER, '--ensure'], { encoding: 'utf8', timeout: 120_000, windowsHide: true });
if (r.stdout) process.stdout.write(r.stdout);
if (r.status !== 0) {
  if (r.stderr) process.stderr.write(r.stderr);
  console.error(`[prepare-aero-runtime] failed (exit ${r.status})`);
  process.exit(r.status || 1);
}
