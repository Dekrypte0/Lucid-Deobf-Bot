/**
 * Lucid Deobf Bot — Unluau adapter (v2.29.0).
 *
 * Unluau (bananasov/unluau, 1.0.9-alpha) is a .NET decompiler for Luau
 * bytecode (RSB1 Roblox containers and raw Luau chunks) → readable source.
 * It is Luau-only — standard Lua 5.x bytecode stays with the jte adapter.
 *
 * No prebuilt binary is committed: upstream publishes single-file builds for
 * win-x86/win-x64 from its own release pipeline (source targets net11.0), so
 * drop `Unluau.CLI` (or `Unluau.CLI.exe` / `Unluau.CLI.dll`) into
 * `deobfuscators/unluau/dist/` and the lane activates automatically.
 *
 * Resolution order:
 *   1. $UNLUAU_BIN / $UNLUAU_CLI (explicit file override)
 *   2. <repo>/deobfuscators/unluau/dist/
 *   3. <repo>/vendor/external/unluau/
 *   4. <repo>/bin/
 * `.dll` targets are launched through `dotnet` (DOTNET_ROLL_FORWARD=LatestMajor
 * lets a net8/net9 host run net10/net11 apps).
 *
 * Contract mirrors src/jte-lift.js: never throws, always cleans its temp dir,
 * returns { ok:false, note } with an honest reason when unavailable/failed.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnHardened } from './security.js';
import { hasSubstantiveLua } from './validate.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const MAX_INPUT_BYTES = 32 * 1024 * 1024;

// Luau bytecode version byte values accepted by luac-parser / jte's sniffing
// (historical 0, 3..14, and the 100 marker). Raw chunks have no container
// magic, so we additionally require a binary footprint (NUL bytes) before
// treating a buffer as Luau bytecode.
const LUAU_VERSIONS = new Set([0, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 100]);

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

/**
 * Strict Luau bytecode sniff for arbitrary uploads.
 * RSB1 is the Roblox serialized container magic; raw Luau chunks start with
 * the version byte and are binary, so plain text that happens to begin with a
 * control byte (e.g. a leading newline) is never misclassified.
 */
export function isUnluauInput(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) return false;
  if (buf.subarray(0, 4).toString('latin1') === 'RSB1') return true;
  if (buf.subarray(0, 4).toString('latin1') === '\x1bLua') return false; // standard Lua bytecode → jte
  if (buf.length < 16 || !LUAU_VERSIONS.has(buf[0])) return false;
  const head = buf.subarray(0, Math.min(buf.length, 1024));
  return head.includes(0);
}

/** Locate an Unluau CLI binary. Returns { path, kind: 'exe'|'dll' } | null. */
export function resolveUnluau() {
  const env = process.env.UNLUAU_BIN || process.env.UNLUAU_CLI;
  if (env && isFile(env)) return { path: env, kind: /\.dll$/i.test(env) ? 'dll' : 'exe' };
  const dirs = [
    path.join(ROOT, 'deobfuscators', 'unluau', 'dist'),
    path.join(ROOT, 'vendor', 'external', 'unluau'),
    path.join(ROOT, 'bin'),
  ];
  const names = process.platform === 'win32'
    ? ['Unluau.CLI.exe', 'unluau.exe', 'Unluau.CLI.dll', 'Unluau.CLI', 'unluau']
    : ['Unluau.CLI', 'unluau', 'Unluau.CLI.dll', 'Unluau.CLI.exe', 'unluau.exe'];
  for (const dir of dirs) {
    for (const name of names) {
      const p = path.join(dir, name);
      if (isFile(p)) return { path: p, kind: /\.dll$/i.test(name) ? 'dll' : 'exe' };
    }
  }
  return null;
}

/** Is an Unluau CLI binary available in this deployment? (Cheap — no spawn.) */
export function hasUnluau() {
  return resolveUnluau() !== null;
}

/** Alias mirroring jteBinaryPresent() naming. */
export function unluauBinaryPresent() {
  return hasUnluau();
}

/** Safe status snapshot for /health and the status page (no full host paths). */
export function unluauStatus() {
  const desc = resolveUnluau();
  if (desc) return { available: true, binary: path.basename(desc.path), kind: desc.kind, reason: null };
  return {
    available: false,
    binary: null,
    kind: null,
    reason: 'Unluau.CLI not found — drop Unluau.CLI(.exe) into deobfuscators/unluau/dist/ (or set UNLUAU_BIN)',
  };
}

/**
 * Decompile a Luau bytecode buffer to readable source via Unluau.CLI.
 * @param {Buffer} buf - Luau bytecode (RSB1 or raw chunk)
 * @param {{ timeoutMs?: number, disassemble?: boolean }} [opts]
 * @returns {Promise<{ ok: boolean, code?: string, how?: string, note?: string }>}
 */
export async function unluauDecompile(buf, opts = {}) {
  const desc = resolveUnluau();
  if (!desc) {
    return { ok: false, note: 'Unluau.CLI not found — drop Unluau.CLI(.exe) into deobfuscators/unluau/dist/ (or set UNLUAU_BIN)' };
  }
  if (!Buffer.isBuffer(buf) || buf.length === 0) return { ok: false, note: 'empty bytecode input' };
  if (buf.length > MAX_INPUT_BYTES) {
    return { ok: false, note: `bytecode input ${buf.length}B exceeds the ${MAX_INPUT_BYTES}B Unluau cap` };
  }

  let dir = null;
  try {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'bx-unluau-'));
    // Unluau sniffs container/bytecode by magic, so no extension is needed.
    const inFile = path.join(dir, 'input');
    const outFile = path.join(dir, 'out.lua');
    await fsp.writeFile(inFile, buf, { mode: 0o600 });
    const cliArgs = [inFile, '-o', outFile];
    if (opts.disassemble) cliArgs.push('-d');
    const bin = desc.kind === 'dll' ? (process.env.DOTNET_EXE || 'dotnet') : desc.path;
    const args = desc.kind === 'dll' ? [desc.path, ...cliArgs] : cliArgs;
    const timeoutMs = Math.max(1_000, Math.min(Number(opts.timeoutMs) || 60_000, 180_000));
    const r = await spawnHardened(bin, args, {
      cwd: dir,
      timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
      label: 'unluau-decompile',
      extraEnv: {
        DOTNET_ROLL_FORWARD: 'LatestMajor',
        PYTHONDONTWRITEBYTECODE: '1',
      },
    });
    if (r.killed) return { ok: false, note: `Unluau timed out after ${timeoutMs}ms` };

    let code = '';
    try {
      const st = await fsp.stat(outFile);
      if (st.isFile() && st.size > 0) code = (await fsp.readFile(outFile)).toString('utf8').replace(/^\uFEFF/, '');
    } catch { /* fall back to stdout */ }
    if (!code.trim() && r.stdout) code = String(r.stdout).replace(/^\uFEFF/, '');

    if (r.code === 0 && code.trim().length >= 8 && hasSubstantiveLua(code)) {
      return {
        ok: true,
        code,
        how: `Unluau.CLI bytecode decompiler${opts.disassemble ? ' (disassembly)' : ''}`,
      };
    }
    const diag = String(r.stderr || r.stdout || '').trim().split(/\r?\n/).slice(-3).join(' | ').slice(0, 180);
    if (r.code !== 0) return { ok: false, note: `Unluau exited ${r.code}${diag ? `: ${diag}` : ''}` };
    return { ok: false, note: `Unluau produced no substantive Lua source${diag ? `: ${diag}` : ''}` };
  } catch (e) {
    return { ok: false, note: String((e && e.message) || e).slice(0, 180) };
  } finally {
    if (dir) await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
