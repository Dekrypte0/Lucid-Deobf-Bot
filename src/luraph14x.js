/**
 * Luraph v14.6 / v14.7 / v14.8 / v14.9 devirtualizer bridge (`vendor/luraph14x/`).
 * Uses `cli.py --engine <version>` (the v14 engines are loaded directly by
 * cli.py; deob.py only registers the v15 plugin). Luau binaries are resolved
 * per-platform (2zvh builds on Windows/macOS/Linux, or LUAU_BIN/LUAU_AST_BIN).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { VENDOR_ROOT, resolvedLuauBinDir, findPython, hasRunnableLuauPair, luauPairInfo } from './py-vendor.js';
import { spawnHardened } from './security.js';
import { verifyCode, hasSubstantiveLua } from './validate.js';

const CLI = path.join(VENDOR_ROOT, 'luraph14x', 'cli.py');

export function hasLuraph14x() {
  return Boolean(findPython() && hasRunnableLuauPair() && fs.existsSync(CLI));
}

export function selectLuraph14xEngine(versionStr) {
  const v = String(versionStr || '').replace(/^v/i, '');
  const m = /^14\.(6|7|8|9)\b/.exec(v);
  if (!m) return null;
  return `14.${m[1]}`;
}

export async function deobfuscateLuraph14x(source, { version = '', filename = 'input.lua', timeoutMs = 120_000 } = {}) {
  const py = findPython();
  if (!py || !hasRunnableLuauPair() || !fs.existsSync(CLI)) return null;
  const engineVersion = selectLuraph14xEngine(version);
  if (!engineVersion) return null;
  const src = String(source || '');
  if (!src.trim()) return null;

  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'bx-l14x-'));
  const inFile = path.join(dir, 'input.luau');
  const outFile = path.join(dir, 'output.luau');
  try {
    await fsp.writeFile(inFile, src, { encoding: 'utf8', mode: 0o600 });
    const luauPair = luauPairInfo() || {};
    const binDir = resolvedLuauBinDir();
    const extraEnv = {
      PATH: `${binDir}${path.delimiter}${process.env.PATH || ''}`,
      PYTHONDONTWRITEBYTECODE: '1',
    };
    if (luauPair.luau) extraEnv.LUAU_BIN = luauPair.luau;
    if (luauPair.ast) extraEnv.LUAU_AST_BIN = luauPair.ast;
    const secs = Math.min(120, Math.max(15, Math.floor(timeoutMs / 1000)));
    const r = await spawnHardened(py, [
      CLI, inFile, '-o', outFile,
      '--engine', engineVersion,
      '--timeout', String(secs),
      '--budget', String(Math.max(10, Math.floor(secs * 0.4))),
      '--trace-fallback',
      '--no-credit',
    ], {
      cwd: path.join(VENDOR_ROOT, 'luraph14x'),
      extraEnv,
      timeoutMs,
      label: `luraph-v${engineVersion}`,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (r.code !== 0 || !fs.existsSync(outFile)) return null;
    let code = '';
    try { code = (await fsp.readFile(outFile, 'utf8')).replace(/\0/g, '').trim(); } catch { return null; }
    if (!code || code.length < 40 || code === src.trim()) return null;
    // A comment-only file (e.g. a behaviour trace with zero recorded
    // statements) is not recovered source; fall through to other lanes.
    if (!hasSubstantiveLua(code)) return null;
    const isTrace = /dynamic trace|reconstructed from observed behaviour/i.test(code);
    if (isTrace) {
      const m = /(\d+)\s+statements recorded/i.exec(code);
      if (m && Number(m[1]) === 0) return null;
    }
    const verification = verifyCode(code, { lang: 'lua', filename });
    return {
      ok: true,
      code,
      verification,
      partial: isTrace,
      how: isTrace
        ? `Luraph ${version || engineVersion} behaviour trace (partial — not complete source)`
        : `Luraph ${version || engineVersion} hybrid CFG+trace devirtualizer`,
    };
  } catch {
    return null;
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
