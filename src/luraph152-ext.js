/**
 * Lucid Deobf Bot — vendored Luraph v15.2 full-pipeline engine (wadaw).
 *
 * Vendors the offline Luraph v15.2 deobfuscation pipeline under
 * vendor/luraph152/ (Python driver + envlog-instrumented Luau host) and
 * exposes it as the primary full-source recovery route for v15.2 builds.
 *
 * How the vendored engine works (all offline, all local):
 *   1. unpack + fingerprint — reads the v15.2 wire format and version marker;
 *   2. the payload VM's dispatch trees are specialized per opcode and
 *      INSTRUMENTED (vm.py) — the build's own interpreter is turned into the
 *      tracer;
 *   3. the instrumented build runs inside luau-envlog (Luau 0.739 + the
 *      8-native __envlog_* host bridge) under a fake Roblox environment
 *      (assets/model.luau) — every executed instruction, constant decode and
 *      control-flow edge is recorded (record.lua/recover.lua);
 *   4. the recorded trace is lifted (ir.py/flow.py/recovery.py) and re-emitted
 *      as real Lua source (emit.py);
 *   5. the recovered source is validated BEHAVIORALLY: it is executed again in
 *      the same host and must reproduce the original's print arguments and
 *      return values exactly (`trace-match`), otherwise the run is reported
 *      incomplete.
 *
 * POLICY — no static peel: this adapter never invokes the engine's
 * `--static` mode. The engine must run the sample dynamically (the trace is
 * the recovery). Static extraction is deliberately out of scope here.
 *
 * Safety model (same containment class as the bot's other native stages):
 *   • the sample and the recovered source run only inside the offline
 *     emulator's fake Roblox environment — never against a real one;
 *   • the CLI is spawned hardened (env-sanitized, wall-clock kill, output
 *     capped) in a throwaway temp dir;
 *   • output is accepted only if the engine itself reports `trace-match` AND
 *     the emitted source parses as Lua/Luau AND differs from the input.
 *
 * `--auth` (Junkie escrow credentials) is intentionally NOT wired: it would
 * make network calls to api.jnkie.com. Everything here runs with auth=None,
 * fully offline.
 */
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnHardened } from './security.js';
import { verifyCode } from './validate.js';
import { findPython } from './py-vendor.js';
import { logger } from './logger.js';

const VENDOR_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'vendor', 'luraph152');
const DEOB_PY = path.join(VENDOR_DIR, 'deobf.py');

let _probe = null;

/** Availability probe — cached. Checks vendor files, exec bits and python3. */
export function probeLuraph152() {
  if (_probe) return _probe;
  let reason = 'ok';
  try {
    if (!fs.existsSync(DEOB_PY)) reason = 'vendored pipeline missing';
    else if (!fs.existsSync(path.join(VENDOR_DIR, 'vm.py'))) reason = 'vm.py missing';
    else if (!fs.existsSync(path.join(VENDOR_DIR, 'assets', 'model.luau'))) reason = 'host model missing';
    else if (!fs.existsSync(path.join(VENDOR_DIR, 'record.lua'))) reason = 'record.lua missing';
    else {
      // The instrumented host is a native binary built for one OS: POSIX ELF
      // `luau-envlog` or Windows `luau-envlog.exe`. Only claim availability
      // when a binary for THIS platform is present and runnable.
      const hostName = process.platform === 'win32' ? 'luau-envlog.exe' : 'luau-envlog';
      const hostBin = path.join(VENDOR_DIR, 'assets', hostName);
      if (!fs.existsSync(hostBin)) reason = `luau-envlog host binary missing for ${process.platform}`;
      else if (process.platform !== 'win32' && !(fs.statSync(hostBin).mode & 0o111)) reason = 'luau-envlog not executable';
      else if (!findPython()) reason = 'python3 not available on host';
    }
  } catch (e) {
    reason = String(e.message || e).slice(0, 80);
  }
  _probe = { available: reason === 'ok', reason, python: reason === 'ok' ? findPython() : null };
  if (_probe.available) logger.info(null, '[luraph152] vendored Luraph v15.2 pipeline ready (dynamic trace mode)');
  else logger.warn(null, `[luraph152] unavailable: ${reason}`);
  return _probe;
}

/** Cheap header gate — is this text worth a v15.2 engine attempt? */
export function looksLikeLuraph152(text) {
  return /Luraph Obfuscator v?15\.2/i.test(text.slice(0, 4096));
}

/**
 * Identify a sample without running it (`--detect`): version marker + wrapper
 * fingerprint only. Used by tests and diagnostics.
 */
export async function detectLuraph152(sampleText, { timeoutMs = 30_000 } = {}) {
  const probe = probeLuraph152();
  if (!probe.available) return { ok: false, reason: probe.reason };

  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'l152d-'));
  try {
    const inPath = path.join(dir, 'input.lua');
    const outPath = path.join(dir, 'out');
    await fsp.writeFile(inPath, sampleText, { mode: 0o600 });
    const r = await spawnHardened(probe.python, [DEOB_PY, inPath, '--detect', '-o', outPath], {
      cwd: dir, timeoutMs, maxBuffer: 16 * 1024 * 1024, label: 'luraph152-detect',
    });
    const report = await readJsonReport(outPath);
    return {
      ok: r.code === 0 && !!report,
      report: report || null,
      stdout: (r.stdout || '').toString('utf8').slice(0, 2000),
    };
  } catch (e) {
    return { ok: false, reason: String(e.message || e).slice(0, 200) };
  } finally {
    try { await fsp.rm(dir, { recursive: true, force: true }); } catch { /* tmp */ }
  }
}

async function readJsonReport(outPath) {
  try {
    const entries = await fsp.readdir(outPath, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const p = path.join(outPath, e.name, 'report.json');
      if (fs.existsSync(p)) return JSON.parse(await fsp.readFile(p, 'utf8'));
    }
  } catch { /* no report */ }
  return null;
}

/**
 * Run the full dynamic pipeline on one sample. Returns null on any miss so
 * the caller falls through to the rest of the chain.
 *
 * @param {string} sampleText full obfuscated source
 * @param {{ timeoutMs?: number, version?: string }} opts
 * @returns {Promise<null | { code, seconds, how, verification, phase, report }>}
 */
export async function runLuraph152(sampleText, { timeoutMs = 200_000, version = 'v15.2' } = {}) {
  const probe = probeLuraph152();
  if (!probe.available) return null;

  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'l152-'));
  const t0 = Date.now();
  try {
    const inPath = path.join(dir, 'input.lua');
    const outPath = path.join(dir, 'out');
    await fsp.writeFile(inPath, sampleText, { mode: 0o600 });

    // NO --static. The dynamic pipeline (trace → recovery → emit → validate)
    // is the only mode this adapter engages — see the policy note above.
    const r = await spawnHardened(probe.python, ['-B', '-X', 'utf8', DEOB_PY, inPath, '-o', outPath, '--details'], {
      cwd: dir, timeoutMs, maxBuffer: 64 * 1024 * 1024, label: 'luraph152',
    });
    const seconds = Math.round((Date.now() - t0) / 100) / 10;
    const stdout = (r.stdout || '').toString('utf8');
    const report = await readJsonReport(outPath);
    if (!report) return null;
    if (report.status !== 'trace-match') {
      logger.info(null, `[luraph152] miss: ${report.status || 'no-status'} @ ${report.failed_stage || '?'}: ${String(report.error || '').slice(0, 140)}`);
      return null;
    }

    // source.lua lives next to report.json inside the result folder
    let code = null;
    try {
      const entries = await fsp.readdir(outPath, { withFileTypes: true });
      for (const e of entries) {
        if (!e.isDirectory()) continue;
        const p = path.join(outPath, e.name, 'source.lua');
        if (fs.existsSync(p)) { code = await fsp.readFile(p, 'utf8'); break; }
      }
    } catch { /* no source */ }
    if (!code) return null;
    if (code.includes('\u0000')) return null;           // trace internals leaked
    if (code === sampleText) return null;               // pass-through, nothing recovered
    const verification = verifyCode(code, { lang: 'lua', filename: 'luraph152-source.lua' });
    if (verification.status !== 'verified') return null;

    const steps = report.steps ?? null;
    const fns = report.functions ?? null;
    const matches = report.source_matches === true && report.trace_matches === true;
    return {
      code,
      seconds,
      phase: 'trace',
      how: `Luraph ${version} full source via vendored wadaw pipeline — dynamic VM trace recovery${steps ? `, ${steps} instructions` : ''}${fns ? `, ${fns} functions` : ''}, print/return-equivalence verified by re-execution (${seconds}s)`,
      verification,
      report: {
        steps,
        functions: fns,
        frames: report.frames,
        trace_matches: report.trace_matches,
        source_matches: report.source_matches,
        one_sided_branches: Array.isArray(report.one_sided_branches) ? report.one_sided_branches.length : report.one_sided_branches,
        dispatch_loops: report.dispatch_loops,
        scope: report.scope,
      },
      stdout: stdout.slice(0, 2000),
    };
  } catch {
    return null; // hard timeout / crash — caller decides next step
  } finally {
    try { await fsp.rm(dir, { recursive: true, force: true }); } catch { /* tmp */ }
  }
}
