/**
 * Rex Luraph v15 engine adapter (v2.44.0).
 *
 * Vendors the `rex-deob` Luraph v15 lifter (vendor/external/rex-deob/engines/
 * luraph15): the protected script runs in an offline fake-Roblox Luau harness,
 * the VM's prototypes are dumped at runtime, and the Python lifter rebuilds
 * source functions from the trace while decoding constants on request.
 *
 * Output contract mirrors the other engine adapters:
 *   { ok, code, how, verification, preserveLift:true, meta:{...} } | { ok:false, error }
 *
 * Honesty rules:
 *   - the raw engine output is delivered unpolished (`--raw`) and flagged
 *     `preserveLift` so the pipeline does not run destructive rewriters over it;
 *   - the raw header (`-- recovery: N% (...)`, `-- run status: ...`,
 *     `-- warning: ...`) is parsed for the truth and stripped from the code;
 *   - anything short of `recovery: 100%` + `run status: finished` + no
 *     warnings is labelled PARTIAL, never sold as a full devirtualization;
 *   - a complete-looking lift that collapses to a single `print("literal")`
 *     statement on a non-trivial input is the known hybrid v15.1 mis-lift and
 *     is rejected;
 *   - runs are strictly offline (`--no-fetch`, DEOB_NO_FETCH=1) inside a fresh
 *     temp dir with only the input file, under spawnHardened's wall clock and
 *     process-tree kill (the Python lifter can spin forever on hard builds).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawnHardened } from './security.js';
import { verifyCode } from './validate.js';
import { findPython } from './py-vendor.js';
import { hasBin } from './native-paths.js';
import { isTrivialPrintOnly } from './aero-lanes.js';
import { logger } from './logger.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(HERE, '..');
const REX_ROOT = path.join(REPO_ROOT, 'vendor', 'external', 'rex-deob', 'engines', 'luraph15');
const REX_DEOB = path.join(REX_ROOT, 'deob.js');
const RUNTIME_DIRS = [
  path.join(REPO_ROOT, 'vendor', 'luraph-lord', 'bin'),
  path.join(REPO_ROOT, 'vendor', 'luraph-v15', 'bin'),
];
const MAX_CODE_BYTES = 2 * 1024 * 1024;

let detectMod = null;
function loadDetect() {
  if (detectMod !== null) return detectMod;
  try {
    detectMod = createRequire(import.meta.url)(path.join(REX_ROOT, 'src', 'detect.js'));
  } catch {
    detectMod = false;
  }
  return detectMod;
}

export function hasRexDeob() {
  try {
    if (!fs.existsSync(REX_DEOB) || !findPython()) return false;
    return RUNTIME_DIRS.some((d) => hasBin(d, 'luau') && hasBin(d, 'luau-ast'));
  } catch { return false; }
}

/**
 * Cheap rex-side detection preview (header / VM-shape scoring), used to decide
 * whether the engine is worth running at all. Returns null when unavailable.
 */
export function rexDetectLuraph(source) {
  const mod = loadDetect();
  if (!mod) return null;
  try {
    const d = mod.detect(String(source ?? ''));
    return { plugin: d.plugin?.name || 'generic', label: d.plugin?.label || '', confidence: Number(d.confidence) || 0 };
  } catch { return null; }
}

function parseRawMeta(raw) {
  const lines = String(raw ?? '').split(/\r?\n/);
  const metaLines = [];
  let i = 0;
  let sawMeta = false;
  while (i < lines.length) {
    const ln = lines[i];
    if (/^--\s*(?:recovery|run status|warning):/.test(ln)) {
      metaLines.push(ln); sawMeta = true; i += 1; continue;
    }
    if (sawMeta && /^--\s{3}/.test(ln)) { metaLines.push(ln); i += 1; continue; }
    if (sawMeta && ln.trim() === '') { i += 1; break; }
    break;
  }
  const text = metaLines.join('\n');
  const rec = /^--\s*recovery:\s*(\d+(?:\.\d+)?)%\s*\((\d+)\s+functions lifted,\s*(\d+)\s+blocks unlifted(?:,\s*(\d+)\s+runtime blocks not lifted)?\)/m.exec(text);
  const statusMatch = /^--\s*run status:\s*(.+)$/m.exec(text);
  const warnings = metaLines
    .filter((l) => /^--\s*warning:/.test(l))
    .map((l) => l.replace(/^--\s*warning:\s*/, '').trim())
    .filter(Boolean);
  return {
    header: metaLines,
    recoveryPct: rec ? Number(rec[1]) : null,
    functions: rec ? Number(rec[2]) : null,
    unliftedBlocks: rec ? Number(rec[3]) : null,
    runtimeBlocks: rec && rec[4] !== undefined ? Number(rec[4]) : 0,
    runStatus: statusMatch ? statusMatch[1].trim() : null,
    warnings,
    body: lines.slice(i).join('\n').replace(/^\n+/, ''),
  };
}

function partialNoteFor(meta, report) {
  const parts = [];
  if (meta.recoveryPct !== null) {
    let s = `${meta.recoveryPct}% recovered (${meta.functions} function${meta.functions === 1 ? '' : 's'} lifted, ${meta.unliftedBlocks} block${meta.unliftedBlocks === 1 ? '' : 's'} unlifted`;
    if (meta.runtimeBlocks) s += `, ${meta.runtimeBlocks} runtime block${meta.runtimeBlocks === 1 ? '' : 's'} not lifted`;
    parts.push(s + ')');
  } else if (report && Number.isFinite(Number(report.functions))) {
    parts.push(`${report.functions} function${Number(report.functions) === 1 ? '' : 's'} lifted`);
  }
  if (meta.runStatus && !/^finished\b/i.test(meta.runStatus)) {
    parts.push(`runtime stopped: ${meta.runStatus.replace(/\s+/g, ' ').slice(0, 120)}`);
  }
  if (meta.warnings.length) parts.push(meta.warnings[0].replace(/\s+/g, ' ').slice(0, 140));
  if (!parts.length) parts.push('the engine could not verify every VM block');
  return `**Partial lift** — rex v15 engine: ${parts.join('; ')}. This is not a complete devirtualization.`;
}

/**
 * @param {string} source
 * @param {{filename?:string, timeoutMs?:number, version?:string|null,
 *          forcePlugin?:boolean, runTimeoutS?:number, budget?:number,
 *          maxRuns?:number, minSubstanceBytes?:number}} opts
 */
export async function deobfuscateRexDeob(source, {
  filename = 'input.lua',
  timeoutMs = 120_000,
  version = null,
  forcePlugin = false,
  runTimeoutS = null,
  budget = 25,
  maxRuns = 6,
} = {}) {
  if (!hasRexDeob()) {
    return { ok: false, error: 'rex Luraph v15 engine unavailable (deob.js, python or luau runtime missing)' };
  }
  const src = String(source ?? '');
  if (!src.trim()) return { ok: false, error: 'rex: empty input' };

  const detected = rexDetectLuraph(src);
  let plugin = detected?.plugin || 'generic';
  let forced = false;
  if (plugin === 'luarmor_client') {
    return { ok: false, error: 'rex: Luarmor whitelist client detected — not devirtualizable' };
  }
  const v15Version = /^v?15(?:\.|$)/i.test(String(version || ''));
  if (plugin !== 'luraph_v15') {
    if (forcePlugin || v15Version) {
      // Header-only or hybrid v15 builds (and shapes rex scores generic) get
      // the explicit Luraph v15 plugin instead of the generic trace path.
      forced = true;
      plugin = 'luraph_v15';
    } else {
      return { ok: false, error: `rex: input not recognised as Luraph v15 (detector: ${plugin}${detected ? `, ${Math.round(detected.confidence * 100)}%` : ''})` };
    }
  }

  const py = findPython();
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-'));
  const inPath = path.join(workDir, 'input.lua');
  const outPath = path.join(workDir, 'out.raw.lua');
  const t0 = Date.now();
  try {
    fs.writeFileSync(inPath, Buffer.from(src, 'utf8'), { mode: 0o600 });
    const runS = Math.max(10, Math.min(60, Number.isFinite(Number(runTimeoutS)) ? Number(runTimeoutS) : Math.floor(timeoutMs / 1000) - 5));
    const args = [
      REX_DEOB, inPath, '-o', outPath,
      '--raw', '--no-fetch', '--no-report',
      '--timeout', String(runS),
      '--budget', String(Math.max(5, Math.min(60, Number(budget) || 25))),
      '--max-runs', String(Math.max(1, Math.min(12, Number(maxRuns) || 6))),
    ];
    if (forced) args.push('--plugin', 'luraph_v15');
    const r = await spawnHardened(process.execPath, args, {
      cwd: REX_ROOT,
      timeoutMs: Math.max(15_000, Number(timeoutMs) || 120_000),
      label: 'rex-deob',
      maxBuffer: 8 * 1024 * 1024,
      extraEnv: { PYTHON_BIN: py, DEOB_NO_FETCH: '1' },
      prependPath: RUNTIME_DIRS,
    });
    if (r.killed) {
      return { ok: false, error: `rex engine timed out after ${Math.round((Date.now() - t0) / 1000)}s` };
    }
    let raw;
    try { raw = fs.readFileSync(outPath, 'utf8'); } catch { raw = ''; }
    if (!raw.trim()) {
      const tail = String(r.stderr || r.stdout || '').split(/\r?\n/).filter(Boolean).slice(-3).join(' | ').slice(0, 300);
      return { ok: false, error: tail || `rex exit ${r.code} — no output` };
    }
    if (raw.length > MAX_CODE_BYTES) return { ok: false, error: `rex output too large (${raw.length} bytes)` };
    if (raw.includes('\u0000')) return { ok: false, error: 'rex output contains NUL bytes' };
    const rawMeta = parseRawMeta(raw);
    const body = rawMeta.body;
    if (!body.trim()) return { ok: false, error: 'rex output is empty after stripping its header' };
    if (body.trim() === src.trim()) return { ok: false, error: 'rex echoed the input verbatim — nothing recovered' };
    const trivialPrint = isTrivialPrintOnly(body);
    // Hybrid v15.1 builds are the known single-`print("literal")` mis-lift
    // shape (a genuine one-line v15.0 program such as closure-maker's
    // `print("hello")` is a complete lift, not a mis-lift).
    const srcVer = /This file was protected using Luraph Obfuscator v(\d+(?:\.\d+)?)/.exec(src.slice(0, 4096))?.[1] || null;
    const hybrid151 = /^v?15\.1(?:\.|$)/i.test(String(version || '')) || srcVer === '15.1';
    if (trivialPrint && hybrid151 && src.length > 400) {
      return { ok: false, error: 'rex lift collapsed to a single print literal (known mis-lift on hybrid v15.1 builds)' };
    }
    let report = null;
    try { report = JSON.parse(fs.readFileSync(outPath + '.report.json', 'utf8')); } catch { /* optional */ }
    const verification = verifyCode(body, { lang: 'lua', filename: 'deobfuscated.lua' });
    if (verification.status === 'failed') {
      return { ok: false, error: `rex lift failed Lua parse (${String(verification.detail || '').slice(0, 120)})` };
    }
    const completed = rawMeta.runStatus ? /^finished\b/i.test(rawMeta.runStatus) : false;
    const partial = !(rawMeta.recoveryPct !== null
      && rawMeta.recoveryPct >= 100
      && rawMeta.unliftedBlocks === 0
      && completed
      && rawMeta.warnings.length === 0);
    const partialNote = partial ? partialNoteFor(rawMeta, report) : null;
    const meta = {
      engine: 'rex-deob',
      plugin,
      detector: detected?.plugin || 'generic',
      forced,
      recoveryPct: rawMeta.recoveryPct,
      functions: rawMeta.functions ?? (report && Number.isFinite(Number(report.functions)) ? Number(report.functions) : null),
      unliftedBlocks: rawMeta.unliftedBlocks ?? (report && Number.isFinite(Number(report.unlifted_blocks)) ? Number(report.unlifted_blocks) : null),
      runtimeBlocks: rawMeta.runtimeBlocks,
      runStatus: rawMeta.runStatus,
      warnings: rawMeta.warnings,
      header: rawMeta.header,
      partial,
      partialNote,
      trivialPrint,
      report,
      seconds: Math.round((Date.now() - t0) / 100) / 10,
      version: version || null,
    };
    const verLabel = version || 'v15';
    return {
      ok: true,
      code: body,
      how: partial
        ? `Luraph ${verLabel} partial lift (rex v15 engine — offline runtime trace + constant decoding)`
        : `Luraph ${verLabel} devirtualized lift (rex v15 engine — offline runtime trace + constant decoding)`,
      verification,
      preserveLift: true,
      meta,
    };
  } catch (e) {
    logger.warn({ err: String(e?.message || e).slice(0, 180) }, 'rex-deob: run failed');
    return { ok: false, error: String(e?.message || e).slice(0, 300) };
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /* best-effort */ }
  }
}
