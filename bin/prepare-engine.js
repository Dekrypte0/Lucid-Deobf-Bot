/**
 * Verify the repo-owned Rust CLI is present before bot startup.
 * Production Docker images compile it in the Rust builder stage. Local users
 * can build it with `cd engine && cargo build --locked --release`.
 * No mutable release download is performed at boot.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CONFIG, ensureVarDir } from '../src/config.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const candidates = [
  CONFIG.enginePath,
  path.join(ensureVarDir('engine'), 'bypassx-deobf'),
  path.join(root, 'bin', 'bypassx-deobf'),
  path.join(root, 'engine', 'target', 'release', 'bypassx-deobf'),
].filter(Boolean);

function verify(file) {
  try {
    const stat = fs.statSync(file);
    fs.accessSync(file, fs.constants.X_OK);
    if (!stat.isFile() || stat.size < 64 * 1024) return false;
  } catch {
    return false;
  }
  const probe = spawnSync(file, ['--version'], {
    timeout: 15_000,
    encoding: 'utf8',
    env: { PATH: process.env.PATH || '/usr/bin:/bin' },
  });
  if (probe.error || probe.status !== 0) {
    console.warn(`engine not runnable: ${String(probe.error?.message || probe.stderr || 'nonzero exit').slice(0, 200)}`);
    return false;
  }
  console.log(`engine ready at ${file}: ${(probe.stdout || '').trim().split('\n')[0].slice(0, 100)}`);
  return true;
}

const pathFound = candidates.find((file) => {
  try { fs.accessSync(file, fs.constants.X_OK); return true; } catch { return false; }
});
if (pathFound && verify(pathFound)) process.exit(0);
console.warn('Rust engine unavailable; starting the bot in degraded mode.');
console.warn('Build with `cd engine && cargo build --locked --release` or set ENGINE_PATH to a compatible executable.');
