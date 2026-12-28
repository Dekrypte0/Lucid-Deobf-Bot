/**
 * Lucid Deobf Bot — external Luraph v15 devirtualizer (vendored engine).
 *
 * Vendors caomod2077/Deobfuscator-Luraph-V15 (MIT) under vendor/luraph-v15/
 * and exposes it as a full-source recovery stage for Luraph v15/v14 builds.
 *
 * The vendored engine recovers TRUE source (CFG + SSA lift, closure
 * reconstruction, live constant decryption) for the standard Luraph v15
 * closure-maker layout — the shape our own real-Luau devirtualizer cannot
 * fully lift (it covers the CPS-loader/hybrid layout instead). The two are
 * complementary: the pipeline tries this engine first for v15 and falls
 * through to our own chain on any miss.
 *
 * Safety model (same containment class as our own bin/luau stage):
 *   • the sample runs inside the vendored offline Roblox emulator (envlog),
 *     never against a real environment;
 *   • the whole CLI is spawned hardened (env-sanitized, wall-clock kill,
 *     output-capped) in a throwaway temp dir;
 *   • output is accepted only if it parses as Lua/Luau, contains no trace
 *     internals (NUL markers) and differs from the input.
 */
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawnHardened } from './security.js';
import { verifyCode, hasSubstantiveLua, isProbeOnlyTrace } from './validate.js';
import { logger } from './logger.js';
import { resolveLuauBinary } from './luraph-rust.js';

const VENDOR_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'vendor', 'luraph-v15');
const DEOB_JS = path.join(VENDOR_DIR, 'deob.js');

let _probe = null;
let _pythonCache = null;

/** Run a tool synchronously with a hard timeout; never throws. */
function runTool(bin, args, timeoutMs = 8_000) {
  try {
    const r = spawnSync(bin, args, { encoding: 'utf8', timeout: timeoutMs, windowsHide: true });
    return {
      ok: r.status === 0 && !r.error,
      status: r.status,
      stdout: (r.stdout || '').toString(),
      stderr: (r.stderr || '').toString(),
      error: r.error ? String(r.error.message || r.error) : null,
    };
  } catch (e) {
    return { ok: false, status: null, stdout: '', stderr: '', error: String(e?.message || e) };
  }
}

/**
 * Resolve a runnable Python 3.10+ interpreter (honours PYTHON_BIN first).
 * Absolute fallbacks cover minimal-PATH hosts (pm2/cron/containers) where
 * python3 exists but is not on PATH.
 * @returns {{ ok: boolean, bin: string|null, version?: string, error?: string }}
 */
export function resolvePython({ refresh = false } = {}) {
  if (_pythonCache && !refresh) return _pythonCache;
  const candidates = [];
  if (process.env.PYTHON_BIN) candidates.push(process.env.PYTHON_BIN);
  if (process.platform === 'win32') candidates.push('python', 'py', 'python3');
  else candidates.push('python3', 'python', '/usr/bin/python3', '/usr/local/bin/python3', '/bin/python3');
  let detail = 'python3 not found on PATH (need Python 3.10+ for the v15 harness)';
  for (const bin of candidates) {
    const r = runTool(bin, ['-c', 'import sys; sys.stdout.write("%d.%d.%d" % sys.version_info[:3])']);
    if (!r.ok) {
      if (r.error && /ENOENT|not found/i.test(r.error)) continue;
      if (!r.stdout && !r.stderr && !r.error) continue;
      detail = `${bin} is not a runnable Python (${(r.stderr || r.error || `exit ${r.status}`).trim().slice(0, 80)})`;
      continue;
    }
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(r.stdout.trim());
    if (!m) { detail = `${bin} did not report a Python version`; continue; }
    const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (major < 3 || (major === 3 && minor < 10)) {
      detail = `${bin} is Python ${major}.${minor}.${patch} (need 3.10+)`;
      continue;
    }
    _pythonCache = { ok: true, bin, version: `${major}.${minor}.${patch}` };
    return _pythonCache;
  }
  _pythonCache = { ok: false, bin: null, error: detail };
  return _pythonCache;
}

/** Execute a trivial Lua script through a resolved Luau tool. */
function checkLuauTool(kind, bin) {
  if (!bin) return { ok: false, error: `no ${kind} binary resolved` };
  let dir = null;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bxext-probe-'));
    const file = path.join(dir, 'probe.lua');
    fs.writeFileSync(file, 'print("lucid-probe-ok")\n', { mode: 0o600 });
    const r = runTool(bin, [file]);
    const out = r.stdout || '';
    if (!r.ok) {
      const why = (r.error || r.stderr || out || `exit ${r.status}`).trim().replace(/\s+/g, ' ').slice(0, 100);
      return { ok: false, error: `${kind} did not execute (${why})` };
    }
    if (kind === 'luau' && !out.includes('lucid-probe-ok')) {
      return { ok: false, error: 'luau did not run a trivial script' };
    }
    if (kind === 'luau-ast' && !out.includes('"root"')) {
      return { ok: false, error: 'luau-ast did not emit an AST' };
    }
    return { ok: true, bin };
  } catch (e) {
    return { ok: false, error: `${kind} probe failed: ${String(e?.message || e).slice(0, 80)}` };
  } finally {
    if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* tmp */ } }
  }
}

/** Load the vendored CLI in --detect mode to prove it runs under this Node. */
function checkVendorEngine() {
  if (!fs.existsSync(DEOB_JS)) return { ok: false, error: 'vendored engine missing' };
  let dir = null;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bxext-probe-'));
    const file = path.join(dir, 'probe.lua');
    fs.writeFileSync(file, 'local x = 1\nprint(x)\n', { mode: 0o600 });
    const r = runTool(process.execPath, [DEOB_JS, file, '--detect'], 15_000);
    if (!r.ok) {
      const why = (r.error || r.stderr || r.stdout || `exit ${r.status}`).trim().replace(/\s+/g, ' ').slice(0, 120);
      return { ok: false, error: `vendored deob.js failed to load (${why})` };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 100) };
  } finally {
    if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* tmp */ } }
  }
}

/**
 * Availability probe — cached. Checks the vendored CLI loads, that both Luau
 * tools actually execute a trivial script/parse, and that a Python 3.10+
 * interpreter is runnable. Distinguishes each failure in `reason`.
 * @returns {{ available: boolean, reason: string, python: string|null,
 *   pythonVersion: string|null, luau: string|null, luauAst: string|null }}
 */
export function probeExtEngine({ refresh = false } = {}) {
  if (_probe && !refresh) return _probe;
  const details = { python: null, pythonVersion: null, luau: null, luauAst: null };
  let reason = 'ok';
  try {
    const vendor = checkVendorEngine();
    if (!vendor.ok) {
      reason = vendor.error;
    } else {
      const luau = resolveLuauBinary('luau');
      const luauAst = resolveLuauBinary('luau-ast');
      details.luau = luau || null;
      details.luauAst = luauAst || null;
      const lc = checkLuauTool('luau', luau);
      if (!lc.ok) {
        reason = luau ? lc.error : 'no runnable luau runtime (set LUAU_BIN)';
      } else if (!luauAst) {
        reason = 'no runnable luau-ast runtime (set LUAU_AST_BIN)';
      } else {
        const ac = checkLuauTool('luau-ast', luauAst);
        if (!ac.ok) {
          reason = ac.error;
        } else {
          const py = resolvePython({ refresh });
          if (!py.ok) reason = py.error;
          else { details.python = py.bin; details.pythonVersion = py.version; }
        }
      }
    }
  } catch (e) {
    reason = String(e?.message || e).slice(0, 100);
  }
  _probe = { available: reason === 'ok', reason, ...details };
  if (_probe.available) {
    logger.info(null, `[luraph-ext] vendored Luraph v15 engine ready (python ${details.pythonVersion} at ${details.python})`);
  } else {
    logger.warn(null, `[luraph-ext] unavailable: ${reason}`);
  }
  return _probe;
}

/** Test helper — drop cached probe / Python resolution results. */
export function resetExtProbe() {
  _probe = null;
  _pythonCache = null;
}

/**
 * Run one vendored-engine phase.
 * @param {string} sampleText full obfuscated source
 * @param {{ timeoutMs?: number, version?: string, extraArgs?: string[], label?: string }} opts
 * @returns {Promise<null | { code, seconds, how, verification, phase }>} null on any miss
 */
async function runExtPhase(sampleText, { timeoutMs = 150_000, version = 'v15', extraArgs = [], label = 'luraph-ext' } = {}) {
  const probe = probeExtEngine();
  if (!probe.available) return null;

  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'bxext-'));
  const inPath = path.join(dir, 'input.lua');
  const outPath = path.join(dir, 'output.lua');
  await fsp.writeFile(inPath, sampleText, { mode: 0o600 });

  const totalS = Math.max(20, Math.floor(timeoutMs / 1000));
  const args = [
    DEOB_JS, inPath, '-o', outPath,
    '--timeout', String(Math.max(15, Math.floor(totalS * 0.55))),
    '--budget', String(Math.max(10, Math.floor(totalS * 0.35))),
    '--max-runs', '6',
    ...extraArgs,
  ];
  const t0 = Date.now();
  try {
    const luau = resolveLuauBinary('luau');
    const luauAst = resolveLuauBinary('luau-ast');
    const extraEnv = { PYTHONDONTWRITEBYTECODE: '1' };
    // buildSandboxEnv strips PYTHON_BIN unless passed through extraEnv; the
    // vendored pyenv.js honours it first, so the child always uses the exact
    // interpreter the probe validated.
    if (probe.python) extraEnv.PYTHON_BIN = probe.python;
    if (luau) extraEnv.LUAU_BIN = luau;
    if (luauAst) extraEnv.LUAU_AST_BIN = luauAst;
    const r = await spawnHardened(process.execPath, args, {
      cwd: dir,
      timeoutMs,
      maxBuffer: 64 * 1024 * 1024,
      label,
      extraEnv,
    });
    const seconds = Math.round((Date.now() - t0) / 100) / 10;
    const stdout = (r.stdout || '').toString('utf8');
    const diagnostics = `${stdout}\n${(r.stderr || '').toString('utf8')}`;

    let code = null;
    try {
      const st = await fsp.stat(outPath);
      if (st.size > 0) code = await fsp.readFile(outPath, 'utf8');
    } catch { /* no output file */ }

    if (!code) return null;
    if (code.includes('\u0000')) return null;          // behaviour-trace internals
    if (code === sampleText) return null;               // pass-through, nothing recovered
    // Comment-only diagnostics (e.g. a stack-trace frame list from an
    // erred emulator run) are not recovered source — reject so the lane
    // falls through instead of advertising them as a devirtualization.
    if (!hasSubstantiveLua(code)) return null;
    // Luraph's injected anti-analysis probes (throwaway Folder/ScreenGui/
    // Path2D trees, empty task callbacks, signal touch tests) are not the
    // payload: an emulator that aborts inside them leaves only probe code.
    // Reject that trace so the caller tries pes / generic lanes instead of
    // delivering the probe suite as source or as the kept partial.
    if (isProbeOnlyTrace(code)) return null;
    const verification = verifyCode(code, { lang: 'lua', filename: 'luraph15-ext.lua' });
    if (verification.status !== 'verified') return null;

    const fnM = /(\d+) functions?(?: \([^)]*\))?, (\d+) unlifted blocks?/.exec(diagnostics);
    const fns = fnM ? Number(fnM[1]) : null;
    const unlifted = fnM ? Number(fnM[2]) : null;
    const stmtM = /(\d+) statements recorded/.exec(diagnostics);
    const stmts = stmtM ? Number(stmtM[1]) : null;
    const statusM = /run status:\s*([^\r\n]+)/i.exec(diagnostics);
    const runStatus = statusM ? statusM[1].trim() : null;
    // The engine writes a behaviour trace to -o whenever its CFG lift fails,
    // even without --no-devirt (empty lift, nil-call guard, rejected v14
    // scaffold, payload-only trace recovery). Read the diagnostics instead of
    // assuming the first phase is a devirtualization — otherwise a partial
    // trace gets advertised as a complete CFG+SSA lift.
    const traceFallback = /devirtuali[sz]ation produced no output|devirtualized output is broken|writing (?:the )?behaviour trace|payload-attributed recovery from trace|rejected devirtualized output/i.test(diagnostics);
    const trace = extraArgs.includes('--no-devirt') || traceFallback;
    const traceComplete = !trace || /^finished\b/i.test(runStatus || '');
    return {
      code,
      seconds,
      phase: trace ? 'trace' : 'devirt',
      complete: trace ? traceComplete : true,
      functions: fns,
      unlifted,
      runStatus,
      how: trace
        ? `${traceComplete ? 'source' : 'PARTIAL executed statements'} via vendored Luraph ${version} engine — behaviour-trace recovery${stmts ? `, ${stmts} statements recorded` : ''}${runStatus ? `, run ${runStatus}` : ''} (${seconds}s)`
        : `source via vendored Luraph v15 devirtualizer (CFG+SSA lift${fns !== null ? `, ${fns} functions` : ''}${unlifted !== null ? `, ${unlifted} unlifted blocks` : ''}, ${seconds}s)`,
      verification,
    };
  } catch {
    return null; // hard timeout / crash — caller decides next step
  } finally {
    try { await fsp.rm(dir, { recursive: true, force: true }); } catch { /* tmp */ }
  }
}

/**
 * Run the vendored devirtualizer on one sample — two phases:
 *
 *   1. CFG+SSA devirt lift — true full-source reconstruction for the standard
 *      v15 closure-maker layout.
 *   2. behaviour-trace recovery (--no-devirt) — for the hybrid CPS-loader
 *      layout the lifter cannot read ("no closure makers / dispatchers
 *      found"): the sample still runs in the offline emulator and its
 *      executed statements are recorded and re-emitted as real source.
 *
 * Phase 2 splits the remaining time budget with phase 1.
 * @param {string} sampleText full obfuscated source
 * @param {{ timeoutMs?: number, detectedName?: string, version?: string }} opts
 * @returns {Promise<null | { code, seconds, how, verification, phase }>} null on any miss
 */
export async function runExtDeobf(sampleText, { timeoutMs = 150_000, version = 'v15' } = {}) {
  const first = Math.floor(timeoutMs * 0.6);
  const devirt = await runExtPhase(sampleText, { timeoutMs: first, version, label: 'luraph-ext' });
  if (devirt) return devirt;
  const rest = Math.max(20_000, timeoutMs - first);
  return runExtPhase(sampleText, { timeoutMs: rest, version, extraArgs: ['--no-devirt'], label: 'luraph-ext-trace' });
}

// ---- v2.5.0: behaviour-trace sweep for Luraph v14 VM builds ------------------
// The CFG+SSA lifter cannot read the v14 payload-VM layout, but the sample
// still RUNS in the vendored offline emulator (envlog). This stage sweeps the
// trace for everything recoverable:
//   • executed statements — recorded and re-emitted as real readable source;
//   • loadstring()/load() chunks (bootstrap + any decoded remote payload);
//   • game:HttpGet URLs — fetched and their real responses injected for a
//     second pass, so guest-side decoders run on real data and deeper chunks
//     materialize.
// Nothing here can fail the job: every miss returns null and the caller falls
// through to its own chain.

const require = createRequire(import.meta.url);

function parseTraceBody(body) {
  const urls = [];
  for (const m of body.matchAll(/--\s*(https?:\/\/[^\s"']+)/g)) urls.push(m[1]);
  for (const m of body.matchAll(/"(https?:\/\/[^"\s]{12,300})"/g)) urls.push(m[1]);
  const stmtM = /--\s*(\d+) statements recorded/.exec(body);
  const statusM = /-- run status: ([^\n]*)/.exec(body);
  // statements: the trace renders `--@<n> \n<code>` blocks; strip the markers
  // and keep the emitted code lines (comments already carry `--` prefixes).
  const parts = [];
  for (const seg of body.split(/^--@\d+[^\n]*\n/m)) {
    const t = seg.replace(/\x00[^\n]*\n/g, '').trim();
    if (t) parts.push(t);
  }
  return {
    urls: [...new Set(urls)],
    statements: stmtM ? Number(stmtM[1]) : parts.length,
    runStatus: statusM ? statusM[1].trim() : null,
    parts,
  };
}

/** Render the recovered trace as one readable Lua file. */
export function traceToLua({ parts, urls, chunks, runStatus, version }) {
  const head = [
    '-- Lucid Deobf Bot — Luraph behaviour-trace recovery',
    `-- Family: Luraph ${version || 'v14.x'} (payload VM)`,
    '-- Method: the protected build ran inside the vendored offline emulator;',
    '-- every statement it executed was recorded and re-emitted below verbatim.',
    runStatus ? `-- Emulator run: ${runStatus}` : null,
    urls && urls.length ? `-- URLs the loader fetched: ${urls.slice(0, 4).join(', ')}` : null,
    chunks && chunks.length ? `-- loadstring() chunks captured: ${chunks.length}` : null,
    '',
  ].filter((l) => l !== null);
  const body = parts.join('\n\n');
  return head.join('\n') + '\n' + body + '\n';
}

/**
 * Behaviour-trace sweep — see the block comment above.
 * @param {string} sampleText full obfuscated source
 * @param {{ timeoutMs?: number, version?: string, prelude?: string|null,
 *   fetchUrl?: ((url: string) => Promise<string|null>)|null, maxUrlBytes?: number }} opts
 * @returns {Promise<null | { ok: true, statements: number, urls: string[],
 *   chunks: {key: string, text: string}[], traceCode: string, runStatus: string|null,
 *   passes: number, how: string }>}
 */
export async function runExtTrace(sampleText, {
  timeoutMs = 120_000,
  version = 'v14',
  prelude = null,
  fetchUrl = null,
  maxUrlBytes = 2 * 1024 * 1024,
} = {}) {
  const probe = probeExtEngine();
  if (!probe.available) return null;

  let harnessMod;
  try { harnessMod = require(VENDOR_DIR + '/src/harness.js'); } catch { return null; }
  if (!harnessMod || typeof harnessMod.buildHarness !== 'function') return null;

  let luauBin = null;
  try { luauBin = harnessMod.findLuau(); } catch { luauBin = resolveLuauBinary('luau'); }
  if (!luauBin || !fs.existsSync(luauBin)) return null;

  const mkCfg = (httpAnswers) => {
    const cfg = {
      time_budget: Math.max(20, Math.floor(timeoutMs / 2000)),
      report_chunks: true,
      skip_protos: [],
      devirt: false,
      trace: false,
      probe: false,
      ptrace: false,
    };
    if (prelude) cfg.prelude = prelude;
    if (httpAnswers && Object.keys(httpAnswers).length) cfg.http_answers = httpAnswers;
    return cfg;
  };

  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'bxtrace-'));
  try {
    const allChunks = new Map();
    let best = null;
    let passes = 0;
    let httpAnswers = {};
    for (let pass = 1; pass <= 2; pass++) {
      const source = sampleText;
      const built = harnessMod.buildHarness(source, mkCfg(httpAnswers), {});
      const hpath = path.join(dir, `trace-p${pass}.harness.luau`);
      await fsp.writeFile(hpath, built, 'latin1');
      let body = null;
      try {
        const r = await harnessMod.runOnce(luauBin, source, mkCfg(httpAnswers), hpath, Math.max(15, Math.floor(timeoutMs / 1000)), false, {});
        body = r.body;
      } catch { body = null; }
      if (!body) {
        if (best) break;
        return null;
      }
      passes = pass;
      const { chunks } = harnessMod.takeChunks(body);
      for (const [key, text] of chunks) if (!allChunks.has(key)) allChunks.set(key, { key, text });
      const parsed = parseTraceBody(body);
      const cand = { ...parsed, chunks: [...allChunks.values()] };
      if (!best || cand.statements > best.statements) best = cand;
      // pass 2: fetch discovered URLs and inject their real responses
      if (pass === 1 && fetchUrl && parsed.urls.length) {
        for (const u of parsed.urls.slice(0, 4)) {
          try {
            const text = await fetchUrl(u);
            if (typeof text === 'string' && text.length) httpAnswers[u] = text.slice(0, maxUrlBytes);
          } catch { /* unreachable host — pass 2 runs without it */ }
        }
        if (!Object.keys(httpAnswers).length) break;
      } else break;
    }
    if (!best) return null;
    const traceCode = traceToLua({ ...best, version });
    return {
      ok: true,
      statements: best.statements,
      urls: best.urls,
      chunks: best.chunks,
      traceCode,
      runStatus: best.runStatus,
      passes,
      how: `Luraph ${version} behaviour-trace sweep (${passes} emulator pass${passes === 1 ? '' : 'es'}, ${best.statements} statements, ${best.chunks.length} chunks)`,
    };
  } finally {
    try { await fsp.rm(dir, { recursive: true, force: true }); } catch { /* tmp */ }
  }
}
