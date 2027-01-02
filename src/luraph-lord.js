/**
 * Luraph 14.x–15.2 dedicated deobfuscator bridge (v2.39.0).
 *
 * Vendors the Nexus "Luraph 14.x–15.2 Deobfuscator" (vendor/luraph-lord) —
 * the user-directed Luraph engine: the protected script runs offline inside
 * a fake Roblox environment (real Luau VM, built with narrow stack limits —
 * Luraph measures stack depths), the VM's functions are captured at runtime,
 * and the static lifter (luasym symbolic interpreter → codegen) lifts them
 * back to readable Luau. Unrecognized inputs come back as a behaviour trace.
 *
 * Output contract: { ok, code, how, verification?, meta:{ report } }.
 * Memory guard: big scripts want PyPy (~2 GB) — we stay on CPython with a
 * hard wall-clock; the adapter reports honest failure instead of an OOM.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnHardened } from './security.js';
import { verifyCode } from './validate.js';
import { findPython } from './py-vendor.js';
import { logger } from './logger.js';
import { fileURLToPath } from 'node:url';
import { hasBin } from './native-paths.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LORD_ROOT = path.join(HERE, '..', 'vendor', 'luraph-lord');
const DEOB_PY = path.join(LORD_ROOT, 'deob.py');

export function hasLuraphLord() {
  try {
    return fs.existsSync(DEOB_PY) && Boolean(findPython())
      && hasBin(path.join(LORD_ROOT, 'bin'), 'luau');
  } catch { return false; }
}

/** Detection preview (cheap, no run) — used by routes and the picker UI. */
export function luraphLordSupported(version) {
  if (!version) return true; // unknown version: the tool's own detect() decides
  const m = /v?(\d+)\.(\d+)/.exec(String(version));
  if (!m) return true;
  const major = Number(m[1]);
  return major >= 14 && major <= 15; // 14.x – 15.2 per the tool's spec
}

/**
 * Plugin override for builds the tool's own header detector cannot see
 * (header-stripped/wrapper-wrapped files). The v15 lifter is the plugin the
 * tool itself selects for v14.7/v14.8/v14.9 and all v15 builds; other
 * versions keep the tool's own detection (v14.0–v14.6 static paths etc.).
 */
export function lordObfuscatorForVersion(version) {
  const m = /^v?(\d+)\.(\d+)/i.exec(String(version || '').trim());
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  if (major === 15) return 'luraph_v15';
  if (major === 14 && (minor === 7 || minor === 8 || minor === 9)) return 'luraph_v15';
  return null;
}

/**
 * Headerless Luraph 14.x files (stripped or wrapped VM objects, base85
 * loadstring stage) mirror the Python plugin's detection. Used only to pick
 * the bounded fast-lift policy when no detected version is available.
 */
function isHeaderlessV14Source(source) {
  const head = String(source || '').replace(/^\s+/, '').slice(0, 6000);
  if (/return\s*\(\s*\{/.test(head)) {
    let marks = 0;
    if (/=function\((\w+),\1[,)]/.test(head)) marks += 1;
    if (/[,{]\w+=(?:bit32|buffer|string|table|coroutine)\b/.test(head)) marks += 1;
    if (/\b0[bBxX][0-9a-fA-F]*_[0-9a-fA-F_]*/.test(head)) marks += 1;
    if (/"[^"\n]*\\(?:z|u\{|x[0-9a-fA-F]{2})[^"\n]*"/.test(head)) marks += 1;
    if (marks >= 3) return true;
  }
  if (/^return\s*\(\s*function\s*\(\s*\)\s*local [\w,]+=/.test(head)
    && head.slice(0, 400).includes('loadstring')
    && head.slice(0, 400).includes('string.pack')
    && /\[=*\[/.test(head) && head.includes('52200625')) return true;
  return false;
}

/**
 * v14.8 (and headerless 14.x builds without a detected version) runs the
 * 1-round bounded lift: the full multi-round direct lift takes minutes on
 * large builds and gets killed by the adapter's wall clock. One collect +
 * lift round (~12s on the 946 KB ground-truth build) returns the readable
 * functions captured from the trace, labelled PARTIAL RECOVERY in the header
 * and in the report.
 */
export function lordDevirtRounds(version, source) {
  const m = /^v?(\d+)\.(\d+)/i.exec(String(version || '').trim());
  if (m) return Number(m[1]) === 14 && Number(m[2]) === 8 ? 1 : 0;
  return isHeaderlessV14Source(source) ? 1 : 0;
}

function readReport(workDir) {
  // deob.py copies artifacts next to -o using the input stem
  // (<stem>.v15-report.json / <stem>.deobf-report.json), not the output name.
  try {
    const files = fs.readdirSync(workDir)
      .filter((f) => /\.(v15|deobf)-report\.json$/.test(f))
      .map((f) => path.join(workDir, f))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    for (const p of files) {
      try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { /* next */ }
    }
  } catch { /* report is optional */ }
  return null;
}

function partialNoteFromReport(report) {
  const n = (v) => Number.isFinite(Number(v)) ? Number(v) : null;
  const parts = [];
  const fns = n(report?.functions);
  const errors = n(report?.errors);
  const pending = n(report?.pending_constant_requests);
  if (fns !== null) parts.push(`${fns} function${fns === 1 ? '' : 's'} lifted`);
  if (errors) parts.push(`${errors} unlifted block${errors === 1 ? '' : 's'} remaining`);
  if (pending) parts.push(`${pending} unresolved constant request${pending === 1 ? '' : 's'}`);
  const status = String(report?.runtime_status || '').trim();
  if (status && !/^finished/i.test(status)) {
    parts.push(`runtime stopped: ${status.replace(/\s+/g, ' ').slice(0, 100)}`);
  }
  if (!parts.length) parts.push('the engine stopped before lifting every VM block');
  return `**Partial lift** — ${parts.join('; ')}. The lord engine lifted the functions it could capture from the offline Luau VM; this is not a complete devirtualization.`;
}

/**
 * @returns {Promise<{ok:boolean, code?:string, how?:string, verification?:object,
 *   meta?:object, error?:string}|null>}
 */
export async function deobfuscateLuraphLord(source, { filename = 'input.lua', timeoutMs = 420_000, version = null, signal = null } = {}) {
  if (!hasLuraphLord()) return { ok: false, error: 'luraph-lord vendor not prepared (deob.py or bin/luau missing)' };
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lord-'));
  const inPath = path.join(workDir, filename.replace(/[^\w.\-]+/g, '_') || 'input.lua');
  try {
    fs.writeFileSync(inPath, String(source ?? ''), { mode: 0o600 });
    const py = findPython();
    const args = [DEOB_PY, inPath, '-o', path.join(workDir, 'out.lua'), '--no-pypy'];
    const forced = lordObfuscatorForVersion(version);
    if (forced) args.push('--obfuscator', forced);
    const rounds = lordDevirtRounds(version, source);
    if (rounds > 0) args.push('--devirt-rounds', String(rounds));
    const r = await spawnHardened(py, args, {
      timeoutMs: Math.max(30_000, timeoutMs),
      label: 'luraph-lord',
      maxBuffer: 64 * 1024 * 1024,
      cwd: LORD_ROOT,
      signal,
    });
    if (r.killed && signal?.aborted) {
      return { ok: false, error: 'lord aborted — superseded by a preferred lane or the hybrid v15 cap' };
    }
    // The CLI writes the result next to the input (output/<name>) or at -o.
    const candidates = [
      path.join(workDir, 'out.lua'),
      path.join(workDir, 'output', path.basename(inPath)),
      path.join(LORD_ROOT, 'output', path.basename(inPath)),
    ];
    let outPath = null;
    for (const c of candidates) { try { if (fs.existsSync(c) && fs.statSync(c).size > 0) { outPath = c; break; } } catch { /* next */ } }
    if (!outPath) {
      // also scan the output dir for any *.deobf.luau fresh file
      const od = path.join(workDir, 'output');
      if (fs.existsSync(od)) {
        const fresh = fs.readdirSync(od).filter((f) => f.endsWith('.deobf.luau')).map((f) => path.join(od, f));
        if (fresh.length) outPath = fresh.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
      }
    }
    if (!outPath) {
      const err = String(r.stderr || '').split('\n').filter(Boolean).slice(-3).join(' | ').slice(0, 300);
      return { ok: false, error: err || `deob.py exit ${r.code} — no result file` };
    }
    const code = fs.readFileSync(outPath, 'utf8');
    // The tool distinguishes lifts from traces by header shape: lifts carry
    // the credit header ("Deobfuscated by ccjvwsod"); traces carry the
    // run-status markers ("run status: …" / "N statements recorded"). A bare
    // "-- larpcorrupt's luraph fun" line is the ORIGINAL script's own comment
    // (v14 lifts keep it) — not a trace marker.
    const isTrace = /--\s*Deobfuscated by ccjvwsod/i.test(code.slice(0, 600))
      ? false
      : Boolean(
        /run status:|statements? recorded/i.test(code.slice(0, 600))
        || outPath.includes('trace'),
      );
    const verification = verifyCode(code, { lang: 'lua', filename: 'deobfuscated.luau' });
    const report = readReport(workDir);
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    // A lift is structurally complete when the engine left no unlifted blocks,
    // no unstructured jumps, no pending constant requests and no uncaptured
    // runtime functions. The runtime probe can still stop early on the
    // script's own control flow (e.g. a deliberate wait loop in an
    // anti-sandbox branch) — that alone does not make the static lift partial.
    const structurallyComplete = !isTrace && Boolean(report)
      && num(report.functions) > 0
      && num(report.errors) === 0
      && num(report.fallbacks) === 0
      && num(report.pending_constant_requests) === 0
      && num(report.opaque_runtime_functions) === 0
      && !report.lift_error
      && !report.lenient_create_recovery
      && !(Array.isArray(report.disabled_trap_functions) && report.disabled_trap_functions.length > 0);
    const partialRecovery = !isTrace && !structurallyComplete && (
      report?.recovery_status === 'partial'
      || /^--\s*PARTIAL RECOVERY:/m.test(code.slice(0, 400))
    );
    const runtimeStatus = String(report?.runtime_status || '').trim();
    const runtimeStopped = Boolean(runtimeStatus) && !/^finished/i.test(runtimeStatus);
    const completeNote = !isTrace && structurallyComplete
      ? `**Full lift** — ${num(report.functions)} function${num(report.functions) === 1 ? '' : 's'} lifted; 0 unlifted blocks; 0 unresolved constants.${runtimeStopped ? ` The offline runtime probe stopped before the script returned (${runtimeStatus.replace(/\s+/g, ' ').slice(0, 100)}); every captured VM prototype was still lifted statically from the bytecode.` : ''}`
      : null;
    return {
      ok: true,
      code,
      how: isTrace
        ? `Luraph ${version || ''} behaviour trace (lord engine — lift declined)`
        : partialRecovery
          ? `Luraph ${version || '14.x–15.2'} partial lift (lord engine — dynamic VM capture + static lift)`
          : `Luraph ${version || '14.x–15.2'} full static lift (lord engine — dynamic VM capture + static lift)`,
      verification,
      meta: {
        report,
        trace: isTrace,
        partial: partialRecovery,
        partialNote: partialRecovery ? partialNoteFromReport(report) : completeNote,
        structurallyComplete,
        runtimeStopped,
        version,
      },
    };
  } catch (e) {
    logger.warn({ err: String(e?.message || e).slice(0, 180) }, 'luraph-lord: run failed');
    return { ok: false, error: String(e?.message || e).slice(0, 300) };
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /* best-effort */ }
    try { fs.rmSync(path.join(LORD_ROOT, 'output'), { recursive: true, force: true }); } catch { /* best-effort */ }
  }
}
