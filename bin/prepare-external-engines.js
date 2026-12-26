/**
 * Lucid Deobf Bot — optional external-engine binary preparer.
 *
 * Downloads the CI-built .NET deobfuscator executables from the
 * `external-engines-v1` GitHub release and unpacks them into
 * var/external-bin/<platform>/. Best-effort: the bot still starts in degraded
 * mode if the asset is missing, falling back to the Rust engine, vendored
 * static lifters, jailed harvest and static peel.
 *
 * Node / Python / Java engines need no download — their sources live in
 * vendor/external/ and only require the corresponding runtime on PATH.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { CONFIG, ensureVarDir } from '../src/config.js';

const BIN_ROOT = CONFIG.externalBinDir ? path.resolve(CONFIG.externalBinDir) : ensureVarDir('external-bin');

async function main() {
  const marker = path.join(BIN_ROOT, 'ready.json');
  if (fs.existsSync(marker)) {
    console.log('external engines: already prepared at', BIN_ROOT);
    return;
  }
  console.log('external engines: downloading', CONFIG.externalEnginesUrl);
  const res = await fetch(CONFIG.externalEnginesUrl, {
    headers: CONFIG.githubToken ? { authorization: `Bearer ${CONFIG.githubToken}` } : {},
    redirect: 'follow',
    signal: AbortSignal.timeout(10 * 60_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1024) throw new Error(`download too small (${buf.length} bytes)`);
  const archive = path.join(BIN_ROOT, 'external-engines.tar.gz');
  await fsp.writeFile(archive, buf, { mode: 0o600 });

  const untar = spawnSync('tar', ['-xzf', archive, '-C', BIN_ROOT], {
    stdio: 'pipe', encoding: 'utf8', timeout: 120_000, windowsHide: true,
  });
  if (untar.status !== 0) throw new Error(`tar failed: ${String(untar.stderr || '').slice(0, 200)}`);
  await fsp.rm(archive, { force: true });

  // Mark Linux executables executable (tar on Linux preserves modes, Windows
  // unpacking does not need +x).
  if (process.platform !== 'win32') {
    const plat = process.arch === 'arm64' ? 'linux-arm64' : 'linux-x64';
    const dir = path.join(BIN_ROOT, plat);
    for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      const p = path.join(dir, name);
      if (fs.statSync(p).isFile()) await fsp.chmod(p, 0o755);
    }
  }
  await fsp.writeFile(marker, JSON.stringify({ url: CONFIG.externalEnginesUrl, at: new Date().toISOString() }), 'utf8');
  console.log('external engines: ready at', BIN_ROOT);
}

main().catch((e) => {
  console.warn('external engines: unavailable (degraded mode):', String(e?.message || e).slice(0, 200));
});
