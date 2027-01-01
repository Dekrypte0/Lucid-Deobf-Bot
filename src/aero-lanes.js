/**
 * Vendored Aero lanes (v2.43.0) — offline Python engines under vendor/aero:
 *
 *   1. Luraph-Logger V2 (vendor/aero/lphx.py) — full devirtualization worker +
 *      fast behaviour-trace backup. `SUCCESS (full)` is a complete lift;
 *      `PARTIAL (fast)` is a trace reconstruction of executed statements only
 *      (often the bootstrap preamble) and is labelled as such, never as full
 *      source. On several v15.1/v15.2 builds the fast worker emits the same
 *      188-byte ScreenGui/Frame/Path2D preamble — callers must compare
 *      candidates instead of trusting every partial blindly.
 *   2. Luraph v15.1 compat engine (vendor/aero/deobf/compat/luraph_v15_1) —
 *      the engine writes a result rubric beside its output. Only
 *      `main result: devirtualized output` decided by `gate 1: complete lift`
 *      is accepted, and only when the lift is substantive (a single
 *      `print("...")` literal is the known mis-lift on hybrid v15.1 samples).
 *      Gate 2 runtime-junk lifts, trace-only runs and runtime-function dumps
 *      are rejected.
 *   3. Fulcrum Python static engine (vendor/aero/fulcrum/fulcrum_cli.py) —
 *      fallback after the MEGA static engine misses (banner-gated).
 *
 * All engines run offline inside spawnHardened (env-scrubbed, wall-clock kill,
 * restricted to a throwaway temp dir). Runtime binaries are placed from
 * vendor/aero/_rt on Windows (or linked from the repo on POSIX) via
 * vendor/aero_runtime.py --ensure, lazily on first probe.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { spawnHardened } from './security.js';
import { verifyCode } from './validate.js';
import { findPython, VENDOR_ROOT } from './py-vendor.js';
import { hasBin } from './native-paths.js';
import { logger } from './logger.js';

const AERO_ROOT = path.join(VENDOR_ROOT, 'aero');
const LPHX = path.join(AERO_ROOT, 'lphx.py');
const COMPAT_ROOT = path.join(AERO_ROOT, 'deobf', 'compat', 'luraph_v15_1');
const COMPAT_DEOB = path.join(COMPAT_ROOT, 'deob.py');
const FULCRUM_CLI = path.join(AERO_ROOT, 'fulcrum', 'fulcrum_cli.py');
const FULCRUM_ENGINE = path.join(AERO_ROOT, 'fulcrum', 'fulcrum-deobf.py');
const RUNTIME_HELPER = path.join(VENDOR_ROOT, 'aero_runtime.py');
const MAX_CODE_BYTES = 2 * 1024 * 1024;
const FULCRUM_BANNER_RE = /^\s*--[^\r\n]*\bobfuscated by Fulcrum\b/im;
const RUNTIME_JUNK_RE = /--\s*Luraph runtime function/i;

// ---------------------------------------------------------------- runtime

let runtimeEnsured = false;

/**
 * Place the Aero/Windows runtimes where the engines expect them (idempotent,
 * local-only: decompresses vendor/aero/_rt on Windows, links repo binaries on
 * POSIX). Runs at most once per process; never throws.
 */
export function ensureAeroRuntime() {
  if (runtimeEnsured) return;
  runtimeEnsured = true;
  try {
    if (!fs.existsSync(RUNTIME_HELPER)) return;
    const py = findPython();
    if (!py) return;
    const need = !hasBin(path.join(VENDOR_ROOT, 'bin'), 'luau')
      || !hasBin(path.join(VENDOR_ROOT, 'bin'), 'luau-ast')
      || !hasBin(path.join(COMPAT_ROOT, 'bin'), 'luau')
      || !hasBin(path.join(COMPAT_ROOT, 'bin'), 'luau-ast');
    if (!need) return;
    const r = spawnSync(py, ['-B', RUNTIME_HELPER, '--ensure'], {
      encoding: 'utf8',
      timeout: 120_000,
      windowsHide: true,
    });
    if (r.status !== 0) {
      logger.warn({ err: String(r.stderr || r.stdout || '').trim().slice(0, 180) }, '[aero] runtime prepare incomplete');
    }
  } catch { /* probes report honest unavailability */ }
}

// ------------------------------------------------------------ Lua text helpers

/**
 * Strip Lua comments (respecting string literals) and return the substantive
 * code plus non-empty line list. Used to reject placeholder/comment-only
 * outputs and trivial single-`print` mis-lifts.
 */
export function luaSubstance(text) {
  const s = String(text ?? '');
  let code = '';
  let i = 0;
  let blockEq = null;
  while (i < s.length) {
    if (blockEq !== null) {
      const close = `]${blockEq}]`;
      if (s.startsWith(close, i)) { i += close.length; blockEq = null; }
      else i += 1;
      continue;
    }
    const ch = s[i];
    if (ch === '-' && s[i + 1] === '-') {
      const m = /^--\[(=*)\[/.exec(s.slice(i));
      if (m) { blockEq = m[1]; i += m[0].length; continue; }
      while (i < s.length && s[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const q = ch;
      code += ch;
      i += 1;
      while (i < s.length) {
        const c = s[i];
        code += c;
        i += 1;
        if (c === '\\') { if (i < s.length) { code += s[i]; i += 1; } continue; }
        if (c === q) break;
      }
      continue;
    }
    if (ch === '[') {
      const m = /^\[(=*)\[/.exec(s.slice(i));
      if (m) {
        const close = `]${m[1]}]`;
        const end = s.indexOf(close, i + m[0].length);
        if (end < 0) { code += s.slice(i); break; }
        code += s.slice(i, end + close.length);
        i = end + close.length;
        continue;
      }
    }
    code += ch;
    i += 1;
  }
  const lines = code.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return { code: code.trim(), lines, lineCount: lines.length };
}

/** True when the text contains real Lua statements (not only comments/blanks). */
export function hasLuaCode(text) {
  return luaSubstance(text).code.length > 0;
}

/**
 * True for a single `print("literal")` statement (comments/blank ignored).
 * That shape is the known bogus "complete lift" guess on hybrid Luraph v15.1
 * samples (`print("blah blah")`), so compat/hphx candidates that collapse to
 * one literal print are not treated as substantive lifts.
 */
export function isTrivialPrintOnly(text) {
  const { lines } = luaSubstance(text);
  if (lines.length !== 1) return false;
  const one = lines[0].trim();
  return /^print\s*\((?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\[(=*)\[[\s\S]*?\]\1\])\s*\)\s*;?$/.test(one);
}

function secondsSince(t0) {
  return Math.round((Date.now() - t0) / 100) / 10;
}

function safeName(filename) {
  return String(filename || 'input.lua').replace(/[^\w.\-]+/g, '_').slice(0, 80) || 'input.lua';
}

// --------------------------------------------------- Luraph-Logger V2 (lphx)

export function hasAeroLuraphLogger() {
  try {
    ensureAeroRuntime();
    return fs.existsSync(LPHX)
      && Boolean(findPython())
      && hasBin(path.join(VENDOR_ROOT, 'bin'), 'luau')
      && hasBin(path.join(VENDOR_ROOT, 'bin'), 'luau-ast');
  } catch { return false; }
}

function parseLphxStdout(stdout) {
  const txt = String(stdout || '');
  const full = /\[\+\]\s*SUCCESS \(full\)/i.test(txt);
  const fast = /\[\+\]\s*PARTIAL \(fast\)/i.test(txt);
  let runStatus = null;
  let functionsRecovered = null;
  for (const m of txt.matchAll(/\[\*\]\s*run:\s*([^\r\n]+)/g)) runStatus = m[1].trim();
  for (const m of txt.matchAll(/\[\*\]\s*pass\s+(\d+):\s+(\d+)\s+functions recovered/g)) {
    const n = Number(m[2]);
    if (Number.isFinite(n) && (functionsRecovered === null || n > functionsRecovered)) functionsRecovered = n;
  }
  return {
    mode: full ? 'full' : fast ? 'partial-fast' : null,
    runStatus,
    truncated: Boolean(runStatus && /stopped|loop|truncated|early/i.test(runStatus)),
    functionsRecovered,
  };
}

/**
 * Run the vendored Luraph-Logger V2 engine (full devirt + fast trace backup).
 * @returns {Promise<{ok:boolean, code?:string, how?:string, verification?:object,
 *   meta?:object, error?:string}>}
 */
export async function deobfuscateAeroLuraphLogger(source, { filename = 'input.lua', timeoutMs = 90_000, signal = null } = {}) {
  if (!hasAeroLuraphLogger()) {
    return { ok: false, error: 'Aero Luraph-Logger V2 unavailable (lphx.py, python3 or vendor/bin luau runtime missing)' };
  }
  const py = findPython();
  const src = String(source ?? '');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aerolphx-'));
  const inPath = path.join(dir, safeName(filename));
  const outPath = path.join(dir, 'out.lua');
  const t0 = Date.now();
  try {
    fs.writeFileSync(inPath, src, { mode: 0o600 });
    const secs = Math.max(10, Math.min(120, Math.floor(timeoutMs / 1000) - 10));
    const outerMs = Math.max(25_000, Math.min(timeoutMs + 20_000, (secs + 35) * 1000));
    const r = await spawnHardened(py, [LPHX, inPath, outPath, '--timeout', String(secs)], {
      cwd: dir,
      timeoutMs: outerMs,
      maxBuffer: 32 * 1024 * 1024,
      label: 'aero-luraph-logger',
      signal,
    });
    if (r.killed && signal?.aborted) {
      return { ok: false, error: 'Luraph-Logger V2 aborted after a parallel lane settled' };
    }
    const stdout = String(r.stdout || '');
    const parsed = parseLphxStdout(stdout);
    const seconds = secondsSince(t0);
    if (r.code !== 0 || !parsed.mode) {
      const tail = stdout.split(/\r?\n/).filter(Boolean).slice(-2).join(' | ').slice(0, 220);
      return { ok: false, error: `lphx exit ${r.code}${tail ? ` — ${tail}` : ' — no completion marker'}` };
    }
    let code = '';
    try { code = fs.readFileSync(outPath, 'utf8'); } catch { /* missing output */ }
    if (!code.trim()) return { ok: false, error: 'Luraph-Logger V2 produced an empty output file' };
    if (code.length > MAX_CODE_BYTES) return { ok: false, error: `Luraph-Logger V2 output too large (${code.length} bytes) — runtime junk rejected` };
    if (code.trim() === src.trim()) return { ok: false, error: 'Luraph-Logger V2 echoed the input verbatim — nothing recovered' };
    if (!hasLuaCode(code)) return { ok: false, error: 'Luraph-Logger V2 output has no executable statements (comments only)' };
    if (RUNTIME_JUNK_RE.test(code)) return { ok: false, error: 'Luraph-Logger V2 output carries encrypted runtime-function stubs — rejected' };
    const verification = verifyCode(code, { lang: 'lua', filename: 'deobfuscated.luau' });
    if (verification.status === 'failed') {
      return { ok: false, error: `Luraph-Logger V2 output failed Lua parse (${verification.detail})` };
    }
    const full = parsed.mode === 'full';
    const how = full
      ? 'Luraph-Logger V2 full devirtualization (vendored Aero engine)'
      : `Luraph-Logger V2 partial trace reconstruction${parsed.truncated ? ' — truncated (run stopped early)' : ''} (vendored Aero engine, fast worker)`;
    const partialNote = full
      ? null
      : `Aero Luraph-Logger V2 fast-worker output is a behaviour-trace reconstruction of executed statements, not a complete devirtualization${parsed.truncated ? '; the emulator run stopped early or looped, so the trace is truncated' : ''}. On layered builds it may only cover the loader/bootstrap preamble.`;
    return {
      ok: true,
      code,
      how,
      verification,
      meta: {
        engine: 'aero-luraph-logger',
        mode: parsed.mode,
        partial: !full,
        truncated: parsed.truncated,
        runStatus: parsed.runStatus,
        functionsRecovered: parsed.functionsRecovered,
        seconds,
        partialNote,
      },
    };
  } catch (e) {
    logger.warn({ err: String(e?.message || e).slice(0, 160) }, 'aero-luraph-logger: run failed');
    return { ok: false, error: String(e?.message || e).slice(0, 220) };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* tmp */ }
  }
}

// ------------------------------------------------- Luraph v15.1 compat engine

export function hasAeroLuraphCompat() {
  try {
    ensureAeroRuntime();
    return fs.existsSync(COMPAT_DEOB)
      && Boolean(findPython())
      && hasBin(path.join(COMPAT_ROOT, 'bin'), 'luau')
      && hasBin(path.join(COMPAT_ROOT, 'bin'), 'luau-ast');
  } catch { return false; }
}

function parseCompatRubric(text) {
  const txt = String(text || '');
  const mainM = /^main result:\s*(.+)$/mi.exec(txt);
  const decidedM = /^decided by:\s*(.+)$/mi.exec(txt);
  const covM = /coverage\s+[\d.]+\/50\s*\(([^)]*)\)/i.exec(txt);
  let coverage = null;
  if (covM) {
    const body = covM[1];
    const num = (re) => { const m = re.exec(body); return m ? Number(m[1]) : null; };
    coverage = {
      raw: body.trim(),
      functions: num(/(\d+)\s+functions?/i),
      stubs: num(/(\d+)\s+stubs?/i),
      undecoded: num(/(\d+)\s+undecoded constants?/i),
      callsOfNil: num(/(\d+)\s+calls of nil/i),
      runtimeEncrypted: num(/(\d+)\s+runtime functions? left encrypted/i),
    };
  }
  return {
    main: mainM ? mainM[1].trim() : '',
    decided: decidedM ? decidedM[1].trim() : '',
    coverage,
  };
}

/**
 * Run the vendored Luraph v15.1 compat engine and accept ONLY a gate-1
 * complete lift that is substantive (not the known single-print mis-lift).
 * @returns {Promise<{ok:boolean, code?:string, how?:string, verification?:object,
 *   meta?:object, error?:string}>}
 */
export async function deobfuscateAeroLuraphCompat(source, { filename = 'input.lua', timeoutMs = 90_000, signal = null } = {}) {
  if (!hasAeroLuraphCompat()) {
    return { ok: false, error: 'Aero Luraph v15.1 compat engine unavailable (deob.py or runtime binaries missing)' };
  }
  const py = findPython();
  const src = String(source ?? '');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aerocompat-'));
  let inPath = path.join(dir, safeName(filename));
  if (!/\.(?:lua|luau)$/i.test(inPath)) inPath += '.lua';
  const outPath = path.join(dir, 'out.lua');
  const t0 = Date.now();
  try {
    fs.writeFileSync(inPath, src, { mode: 0o600 });
    const secs = Math.max(15, Math.min(120, Math.floor(timeoutMs / 1000)));
    const outerMs = Math.max(25_000, timeoutMs + 15_000);
    const r = await spawnHardened(py, [
      COMPAT_DEOB, inPath, '-o', outPath,
      '--timeout', String(Math.max(10, secs - 10)),
      '--devirt-rounds', '40',
    ], {
      cwd: COMPAT_ROOT,
      timeoutMs: outerMs,
      maxBuffer: 64 * 1024 * 1024,
      label: 'aero-luraph-compat',
      signal,
    });
    const seconds = secondsSince(t0);
    const stderrTail = String(r.stderr || '').split(/\r?\n/).filter(Boolean).slice(-2).join(' | ').slice(0, 220);
    if (r.killed && signal?.aborted) {
      return { ok: false, error: `compat aborted after ${seconds}s — no gate-1 lift before the grace deadline` };
    }
    if (r.code !== 0) return { ok: false, error: `compat exit ${r.code}${stderrTail ? ` — ${stderrTail}` : ''}` };
    let code = '';
    try { code = fs.readFileSync(outPath, 'utf8'); } catch { /* no result */ }
    if (!code.trim()) return { ok: false, error: `compat engine produced no result${stderrTail ? ` — ${stderrTail}` : ''}` };
    const stem = outPath.replace(/\.[^.\\/]+$/, '');
    let rubricText = '';
    try { rubricText = fs.readFileSync(`${stem}.rubric.txt`, 'utf8'); } catch { /* rubric required */ }
    if (!rubricText.trim()) return { ok: false, error: 'compat rubric missing — gate cannot be verified' };
    const rubric = parseCompatRubric(rubricText);
    if (!/^devirtualized output/i.test(rubric.main)) {
      return { ok: false, error: `compat rejected: main result is "${rubric.main || 'unknown'}" (not a devirtualized lift)` };
    }
    if (!/gate\s*1\b/i.test(rubric.decided) || !/complete lift/i.test(rubric.decided)) {
      return { ok: false, error: `compat rejected: ${rubric.decided || 'no rubric gate line'}` };
    }
    const cov = rubric.coverage;
    if (cov && ((cov.stubs || 0) > 0 || (cov.undecoded || 0) > 0 || (cov.runtimeEncrypted || 0) > 0)) {
      return { ok: false, error: `compat rejected: coverage reports ${cov.stubs} stubs / ${cov.undecoded} undecoded / ${cov.runtimeEncrypted} encrypted runtime fns — ${cov.raw}` };
    }
    if (code.length > MAX_CODE_BYTES) return { ok: false, error: `compat output too large (${code.length} bytes) — runtime junk rejected` };
    if (RUNTIME_JUNK_RE.test(code)) return { ok: false, error: 'compat output carries "-- Luraph runtime function" junk — rejected' };
    if (code.trim() === src.trim()) return { ok: false, error: 'compat engine echoed the input verbatim — nothing recovered' };
    if (!hasLuaCode(code)) return { ok: false, error: 'compat output has no executable statements' };
    if (isTrivialPrintOnly(code)) {
      return { ok: false, error: 'compat rejected: complete-lift claim collapses to a single print literal (known mis-lift on hybrid v15.1 builds)' };
    }
    const verification = verifyCode(code, { lang: 'lua', filename: 'deobfuscated.lua' });
    if (verification.status === 'failed') {
      return { ok: false, error: `compat output failed Lua parse (${verification.detail})` };
    }
    return {
      ok: true,
      code,
      how: `Luraph v15.1 complete lift (vendored Aero compat engine — ${rubric.decided})`,
      verification,
      meta: {
        engine: 'aero-luraph-compat',
        gate: rubric.decided,
        mainResult: rubric.main,
        coverage: cov,
        rubric: rubricText.slice(0, 4000),
        seconds,
      },
    };
  } catch (e) {
    logger.warn({ err: String(e?.message || e).slice(0, 160) }, 'aero-luraph-compat: run failed');
    return { ok: false, error: String(e?.message || e).slice(0, 220) };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* tmp */ }
  }
}

// ------------------------------------------------------- Fulcrum (Aero Python)

export function hasAeroFulcrum() {
  try {
    ensureAeroRuntime();
    return fs.existsSync(FULCRUM_CLI) && fs.existsSync(FULCRUM_ENGINE) && Boolean(findPython());
  } catch { return false; }
}

/**
 * Banner-gated Fulcrum Python static engine fallback (caller runs MEGA first).
 * @returns {Promise<{ok:boolean, code?:string, how?:string, verification?:object,
 *   meta?:object, error?:string}>}
 */
export async function deobfuscateAeroFulcrum(source, { filename = 'input.lua', timeoutMs = 90_000 } = {}) {
  const src = String(source ?? '');
  if (!FULCRUM_BANNER_RE.test(src.slice(0, 4096))) {
    return { ok: false, error: 'no Fulcrum banner (engine is banner-gated)' };
  }
  if (!hasAeroFulcrum()) {
    return { ok: false, error: 'Aero Fulcrum engine unavailable (python3 or vendored files missing)' };
  }
  const py = findPython();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aerofc-'));
  const inPath = path.resolve(dir, safeName(filename));
  const outPath = path.resolve(dir, 'out.lua');
  const t0 = Date.now();
  try {
    fs.writeFileSync(inPath, src, { mode: 0o600 });
    const secs = Math.max(10, Math.min(60, Math.floor(timeoutMs / 1000)));
    // fulcrum_cli enforces its own hard budget of max(30, timeout+60)s before
    // returning; keep the outer wall-clock kill just past that.
    const outerMs = (secs + 75) * 1000;
    const r = await spawnHardened(py, [FULCRUM_CLI, inPath, '-o', outPath, '--timeout', String(secs)], {
      cwd: dir,
      timeoutMs: outerMs,
      maxBuffer: 32 * 1024 * 1024,
      label: 'aero-fulcrum',
    });
    const seconds = secondsSince(t0);
    if (r.code !== 0) {
      const why = String(r.stderr || r.stdout || '').trim().split(/\r?\n/).slice(-2).join(' | ').slice(0, 220);
      return { ok: false, error: `aero fulcrum exit ${r.code}${why ? ` — ${why}` : ''}` };
    }
    let code = '';
    try { code = fs.readFileSync(outPath, 'utf8'); } catch { /* no output */ }
    if (!code.trim()) return { ok: false, error: 'Aero Fulcrum produced no output' };
    if (code.length > MAX_CODE_BYTES) return { ok: false, error: `Aero Fulcrum output too large (${code.length} bytes)` };
    if (code.trim() === src.trim()) return { ok: false, error: 'Aero Fulcrum echoed the input verbatim — nothing recovered' };
    if (!hasLuaCode(code)) return { ok: false, error: 'Aero Fulcrum output has no executable statements' };
    const parse = verifyCode(code, { lang: 'lua', filename: 'deobfuscated.lua' });
    if (parse.status === 'failed') return { ok: false, error: `Aero Fulcrum output failed Lua parse (${parse.detail})` };
    return {
      ok: true,
      code,
      how: 'Fulcrum static engine (vendored Aero Python engine): SSA + bounded constant folding + CFG structuring — partial candidate, equivalence unverified',
      verification: {
        status: 'partial',
        lang: parse.lang,
        detail: `Fulcrum static candidate — ${parse.detail}; whole-program equivalence unverified`,
        parseStatus: parse.status,
        sourceRecovered: false,
        equivalenceVerified: false,
        note: 'Fulcrum static candidate — constants folded; whole-program equivalence unverified',
      },
      meta: { engine: 'aero-fulcrum', mode: 'static-partial', seconds },
    };
  } catch (e) {
    logger.warn({ err: String(e?.message || e).slice(0, 160) }, 'aero-fulcrum: run failed');
    return { ok: false, error: String(e?.message || e).slice(0, 220) };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* tmp */ }
  }
}
