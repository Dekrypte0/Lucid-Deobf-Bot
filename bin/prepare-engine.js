/**
 * Prepare the repo-owned Rust CLI before bot startup.
 * Prefer an image/local binary, then fetch this repo's published compressed
 * CLI for Node-based Render services that do not build the Dockerfile.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CONFIG, ensureVarDir } from '../src/config.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const engineDir = ensureVarDir('engine');
const target = path.join(engineDir, 'bypassx-deobf');
const candidates = [
  CONFIG.enginePath,
  target,
  path.join(root, 'bin', 'bypassx-deobf'),
  path.join(root, 'engine', 'target', 'release', 'bypassx-deobf'),
].filter(Boolean);

function verify(file, { quiet = false } = {}) {
  try {
    const stat = fs.statSync(file);
    fs.accessSync(file, fs.constants.X_OK);
    if (!stat.isFile() || stat.size < 64 * 1024) return false;
  } catch {
    return false;
  }
  const result = spawnSync(file, ['--version'], {
    timeout: 15_000,
    encoding: 'utf8',
    env: { PATH: process.env.PATH || '/usr/bin:/bin' },
  });
  if (result.error || result.status !== 0) {
    if (!quiet) console.warn(`engine probe failed: ${String(result.error?.message || result.stderr || 'nonzero exit').slice(0, 200)}`);
    return false;
  }
  console.log(`engine ready at ${file}: ${(result.stdout || '').trim().split('\n')[0].slice(0, 100)}`);
  return true;
}

for (const file of candidates) {
  if (verify(file, { quiet: true })) process.exit(0);
}

async function downloadFrom(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') {
    throw new Error('engine asset URL must use HTTPS github.com');
  }
  console.log(`downloading Rust engine: ${url}`);
  const response = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(120_000),
    headers: CONFIG.githubToken ? { authorization: `Bearer ${CONFIG.githubToken}` } : {},
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} for engine asset`);
  const finalHost = new URL(response.url).hostname;
  if (finalHost !== 'github.com' && finalHost !== 'release-assets.githubusercontent.com') {
    throw new Error(`unexpected engine download host: ${finalHost}`);
  }
  const compressed = Buffer.from(await response.arrayBuffer());
  if (compressed.length < 64 * 1024 || compressed.length > 32 * 1024 * 1024) {
    throw new Error(`engine asset size out of bounds (${compressed.length} bytes)`);
  }
  const binary = compressed[0] === 0x1f && compressed[1] === 0x8b
    ? zlib.gunzipSync(compressed, { maxOutputLength: 32 * 1024 * 1024 })
    : compressed;
  if (binary.length < 64 * 1024 || binary.length > 32 * 1024 * 1024) {
    throw new Error(`unpacked engine size out of bounds (${binary.length} bytes)`);
  }
  const temp = `${target}.tmp-${process.pid}`;
  try {
    await fsp.writeFile(temp, binary, { mode: 0o700, flag: 'wx' });
    await fsp.chmod(temp, 0o755);
    if (!verify(temp)) throw new Error('downloaded engine failed --version verification');
    await fsp.rename(temp, target);
  } finally {
    await fsp.rm(temp, { force: true });
  }
}

const canonicalRelease = 'https://github.com/Dekrypte0/Lucid-Deobf-Bot/releases/latest/download/bypassx-deobf.gz';
const urls = [...new Set([canonicalRelease, CONFIG.engineUrl].filter(Boolean))];
let lastError;
for (const url of urls) {
  try {
    await downloadFrom(url);
    lastError = null;
    break;
  } catch (error) {
    lastError = error;
    console.warn(`engine asset failed: ${String(error?.message || error).slice(0, 200)}`);
  }
}
if (lastError) {
  console.error(`Rust engine unavailable: ${String(lastError?.message || lastError).slice(0, 240)}`);
  console.error('Bot will start in degraded mode; Lua deobfuscation needs a valid ENGINE_PATH or published release asset.');
}
