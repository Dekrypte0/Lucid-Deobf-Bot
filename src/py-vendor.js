/**
 * Shared probe & runner helpers for vendored Python (+ optional x86_64 Luau) engines.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const VENDOR_ROOT = path.join(ROOT, 'vendor');
export const LUAU_BIN_DIR = path.join(VENDOR_ROOT, 'luraph-v15', 'bin');

let _python = undefined;
export function findPython() {
  if (_python !== undefined) return _python;
  for (const bin of ['python3', 'python']) {
    try {
      const r = spawnSync(bin, ['-V'], { encoding: 'utf8', timeout: 3000 });
      if (r.status === 0) { _python = bin; return _python; }
    } catch { /* next */ }
  }
  _python = null;
  return _python;
}

const EXE_SUFFIX = process.platform === 'win32' ? '.exe' : '';
function luauPlatformDir() {
  const arch = process.arch === 'arm64' ? 'aarch64' : process.arch === 'x64' ? 'x86_64' : process.arch;
  const osName = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : process.platform;
  return `${osName}-${arch}`;
}

/** Resolve a runnable Luau binary on this host: explicit override, the
 *  platform-matched 2zvh builds, then the legacy luraph-v15 bin dir. */
export function resolveLuauRuntime(name) {
  const override = name === 'luau-ast' ? process.env.LUAU_AST_BIN : process.env.LUAU_BIN;
  const candidates = [
    override,
    path.join(VENDOR_ROOT, 'external', '2zvh-luraph', 'src', 'bin', luauPlatformDir(), `${name}${EXE_SUFFIX}`),
    path.join(LUAU_BIN_DIR, `${name}${EXE_SUFFIX}`),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (!fs.statSync(candidate).isFile()) continue;
      if (process.platform !== 'win32') fs.chmodSync(candidate, fs.statSync(candidate).mode | 0o111);
      return candidate;
    } catch { /* next */ }
  }
  return null;
}

let _luauPair = undefined;
let _luauPairInfo = null;
export function luauPairInfo() {
  if (_luauPair !== undefined) return _luauPairInfo;
  _luauPair = false;
  _luauPairInfo = null;
  const luau = resolveLuauRuntime('luau');
  const ast = resolveLuauRuntime('luau-ast');
  try {
    if (!luau || !ast) return _luauPairInfo;
    const r1 = spawnSync(luau, ['-h'], { encoding: 'utf8', timeout: 3000 });
    const r2 = spawnSync(ast, ['-h'], { encoding: 'utf8', timeout: 3000 });
    _luauPair = !r1.error && !r2.error;
    if (_luauPair) _luauPairInfo = { luau, ast, dir: path.dirname(luau) };
  } catch {
    _luauPair = false;
  }
  return _luauPairInfo;
}

export function hasRunnableLuauPair() {
  return Boolean(luauPairInfo());
}

/** Directory containing the resolved Luau pair (for PATH-based vendors). */
export function resolvedLuauBinDir() {
  return luauPairInfo()?.dir || LUAU_BIN_DIR;
}
