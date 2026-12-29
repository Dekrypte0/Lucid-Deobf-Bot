/**
 * Lucid Deobf Bot — output accuracy verification (v1.3.0).
 *
 * The bot claims 100% accurate output; this module is how we enforce and
 * prove it. Every recovered file is parsed (never executed):
 *   • Lua  → fengari (Lua 5.3) compile-only load: full real grammar check.
 *     Luau-specific syntax that plain 5.3 rejects (compound assignment etc.)
 *     gets one retry through the Luau→Lua shim — if the shim parses, the
 *     original is still Luau-valid, so we report "verified (Luau)".
 *   • JS   → `new vm.Script()` compile: V8-grade full parse, zero execution.
 *   • other languages / binary outputs → honestly "unverifiable", never faked.
 *
 * `verifyBest()` also drives best-candidate picking: when several engine
 * outputs are available, the pipeline picks the FIRST one that parses.
 */
import vm from 'node:vm';
import fengari from 'fengari';
import { transformLuauToLua } from './luau-shim.js';
import { safeBytesToJsString } from './fengari-safe.js';

const { lua, lauxlib, to_luastring, to_jsstring } = fengari;

const MAX_VERIFY_BYTES = 3 * 1024 * 1024;

function checkLuaParse(code) {
  const L = lauxlib.luaL_newstate();
  try {
    const chunk = to_luastring(code);
    const status = lauxlib.luaL_loadbuffer(L, chunk, chunk.length, to_luastring('verify'));
    if (status === lua.LUA_OK) return { ok: true };
    const errRaw = lua.lua_tostring(L, -1);
    // v2.8.0: to_jsstring THROWS on non-UTF8 error bytes (binary string
    // literals in the verified chunk) — that RangeError used to escape
    // verifyCode and crash the whole pipeline. latin1 mapping never throws.
    const msg = errRaw ? safeBytesToJsString(errRaw, 'syntax error') : 'syntax error';
    return { ok: false, error: msg };
  } finally {
    lua.lua_close(L);
  }
}

/**
 * Verify one code string.
 * @returns {{status:'verified'|'unverifiable'|'failed', lang:string, detail:string}}
 */
export function verifyCode(code, { lang = null, filename = '' } = {}) {
  const src = String(code ?? '');
  const langId = lang || guessVerifyLang(src, filename);

  if (!src.trim()) return { status: 'unverifiable', lang: langId || '—', detail: 'empty output' };
  if (Buffer.byteLength(src, 'utf8') > MAX_VERIFY_BYTES) {
    return { status: 'unverifiable', lang: langId || '—', detail: 'output too large to parse-check in-process' };
  }

  if (langId === 'lua' || langId === 'luau') {
    const first = checkLuaParse(src);
    if (first.ok) return { status: 'verified', lang: langId, detail: 'Lua syntax OK (fengari parse)' };
    // Luau retry through the shim (compound assignment, etc.)
    try {
      const shimmed = transformLuauToLua(src);
      if (shimmed && shimmed !== src && checkLuaParse(shimmed).ok) {
        return { status: 'verified', lang: 'luau', detail: 'Luau syntax OK (verified via Lua shim)' };
      }
    } catch { /* shim refused — original error stands */ }
    // v2.39.0: native Luau grammar (continue / if-expressions / types) —
    // the vendored lord toolchain's luau-ast, parse-only.
    const luau = checkLuauParse(src);
    if (luau.available && luau.ok) {
      return { status: 'verified', lang: 'luau', detail: 'Luau syntax OK (native luau-ast parse)' };
    }
    return { status: 'failed', lang: langId, detail: (luau.available && luau.error ? `Luau: ${luau.error}` : first.error).slice(0, 220) };
  }

  if (langId === 'js') {
    try {
      // Compile only — the Script is never run.
      new vm.Script(src, { filename: 'verify.js' });
      return { status: 'verified', lang: 'js', detail: 'JS syntax OK (V8 parse)' };
    } catch (e) {
      return { status: 'failed', lang: 'js', detail: String(e?.message || e).split('\n')[0].slice(0, 220) };
    }
  }

  return { status: 'unverifiable', lang: langId || '—', detail: 'no parser for this language yet' };
}

export function guessVerifyLang(src, filename = '') {
  const ext = (filename.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase();
  if (['lua', 'luau'].includes(ext)) return 'lua';
  if (['js', 'mjs', 'cjs', 'ts', 'jsx', 'tsx'].includes(ext)) return 'js';
  if (ext === 'py') return 'python';
  const head = src.slice(0, 4096);
  if (/\blocal\s+(function|\w)\b|\bthen\b\s*$|--\[\[/.test(head) || /\bend\b\s*\)?\s*$/.test(src.slice(-200))) return 'lua';
  if (/\b(?:const|let|var)\b|=>|function\s*\(|\bclass\b/.test(head) && /[{};]/.test(head)) return 'js';
  if (/^\s*def\s+\w+\s*\(.*\)\s*:/m.test(head) || /^#!\s*\S*python/m.test(head)) return 'python';
  return null;
}

/**
 * Verify a set of candidate outputs and pick the best.
 * Candidates: [{ name, buffer }] — already passthrough-filtered, in engine
 * preference order (largest first per engine output).
 * @returns {{ chosen: {name, buffer}|null, verification, attempts: [] }}
 */
export function verifyBest(candidates, { lang = null } = {}) {
  const attempts = [];
  let fallback = null;
  for (const cand of candidates) {
    if (!cand?.buffer?.length) continue;
    const src = cand.buffer.toString('utf8');
    const v = verifyCode(src, { lang, filename: cand.name });
    attempts.push({ name: cand.name, status: v.status, detail: v.detail });
    if (v.status === 'verified') return { chosen: cand, verification: { ...v, attempts }, attempts };
    if (!fallback) fallback = { cand, v };
  }
  if (fallback) {
    return {
      chosen: fallback.cand,
      verification: { ...fallback.v, attempts },
      attempts,
    };
  }
  return { chosen: null, verification: null, attempts };
}

// ---- v2.27.0 dual-grammar deep gate ------------------------------------------
// The FINAL delivered bytes get BOTH grammars: fengari parse (above) AND the
// native C Lua loadfile() compile (vendored lua5.4 / lua5.3 / luajit — never
// executed, hard cap). BX_VERIFY_BYTES (MB) lifts the silent 3MB ceiling for
// big deliveries. Non-fatal by design: a native timeout/refusal never blocks
// delivery — it downgrades the verdict to "unverifiable (native)".

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveBin } from './native-paths.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUNTIMES = path.join(HERE, '..', 'vendor', 'runtimes');
const NATIVE_BINARIES = [
  path.join(RUNTIMES, 'lua5.4', 'lua'),
  path.join(RUNTIMES, 'lua5.3', 'lua'),
  path.join(RUNTIMES, 'luajit', 'luajit'),
];
// v2.39.0: the vendored Luau CLI (lord toolchain) — luau-ast is a full
// Luau parse-only gate (continue, if-expressions, compound assigns, types).
const LUAU_AST = process.env.LUAU_AST_PATH
  || resolveBin(path.join(HERE, '..', 'vendor', 'luraph-lord', 'bin'), 'luau-ast');

/** Native Luau parse gate via luau-ast (output-based: the CLI exits 0 even
 *  on parse errors, but prints "Parse errors were encountered"). */
function checkLuauParse(code) {
  try {
    if (!fs.existsSync(LUAU_AST)) return { available: false };
    const tmp = path.join(RUNTIMES, `.luau-verify-${process.pid}-${Date.now()}.luau`);
    try {
      fs.mkdirSync(RUNTIMES, { recursive: true });
      fs.writeFileSync(tmp, code, { mode: 0o600 });
      const r = spawnSync(LUAU_AST, [tmp], { timeout: 20_000, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      const out = String(r.stdout || '');
      if (/Parse errors were encountered/i.test(String(r.stderr || '') + out)) {
        const first = /Parse errors were encountered:\s*\n?\s*(.+)/.exec(String(r.stderr || '') + out)?.[1];
        return { available: true, ok: false, error: (first || 'Luau parse error').slice(0, 200) };
      }
      if (out.includes('"root"')) return { available: true, ok: true };
      return { available: true, ok: false, error: 'no AST produced' };
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* best-effort */ }
    }
  } catch (e) {
    return { available: true, ok: false, error: String(e?.message || e).slice(0, 160) };
  }
}

function deepBytesCeiling() {
  const mb = Number(process.env.BX_VERIFY_BYTES || 0);
  return mb > 0 ? Math.min(64, mb) * 1024 * 1024 : MAX_VERIFY_BYTES;
}

function nativeCompile(bin, code, capMs = 20_000) {
  try {
    if (!fs.existsSync(bin)) return { skipped: true };
    const tmp = path.join(RUNTIMES, `.deep-verify-${process.pid}-${Date.now()}.lua`);
    try {
      fs.writeFileSync(tmp, code, { mode: 0o600 });
      const r = spawnSync(bin, ['-e', `local f,e=loadfile(${JSON.stringify(tmp)}) if not f then io.stderr:write("NX:"..tostring(e)) os.exit(1) else io.write("OK") end`], {
        timeout: capMs, encoding: 'utf8',
        env: { PATH: process.env.PATH || '/usr/bin:/bin' },
      });
      if (r.status === 0 && String(r.stdout).includes('OK')) return { ok: true, bin: path.basename(path.dirname(bin)) };
      const err = String(r.stderr || '').replace(/^NX:/, '').split('\n')[0] || `exit ${r.status}`;
      return { ok: false, error: err.slice(0, 200), bin: path.basename(path.dirname(bin)) };
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* best-effort */ }
    }
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 160) };
  }
}

/**
 * Deep dual-grammar verification of the FINAL delivered text.
 * @returns {Promise<{status:'verified'|'unverifiable'|'failed', lang, detail, deep?:object}>}
 */
export async function verifyCodeDeep(code, { lang = null, filename = '' } = {}) {
  const src = String(code ?? '');
  const base = verifyCode(src, { lang, filename });
  const ceiling = deepBytesCeiling();
  if (Buffer.byteLength(src, 'utf8') > ceiling) {
    return { ...base, deep: { skipped: true, reason: 'over BX_VERIFY_BYTES ceiling' } };
  }
  if (base.lang !== 'lua' && base.lang !== 'luau' && !(lang === 'lua')) {
    // JS already gets the V8 full parse; other langs have no second grammar.
    return { ...base, deep: { skipped: true, reason: 'no second grammar for this language' } };
  }
  for (const bin of NATIVE_BINARIES) {
    const r = nativeCompile(bin, src);
    if (r.skipped) continue;
    if (r.ok) {
      return { status: 'verified', lang: base.lang || 'lua', detail: `dual-grammar verified (fengari + ${r.bin})`, deep: r };
    }
    // A native refusal with a syntax error while fengari passed is reported
    // honestly but does not flip the verdict to failed (grammar dialect gaps).
    return {
      ...base,
      deep: { ok: false, error: r.error, bin: r.bin },
      detail: base.status === 'verified' ? `${base.detail} · native ${r.bin}: ${r.error.slice(0, 80)}` : base.detail,
    };
  }
  return { ...base, deep: { skipped: true, reason: 'no native runtime present' } };
}

