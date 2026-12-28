/**
 * Lucid Deobf Bot — Luraph v15.2 recovery bridge (vendored pes-151 engine).
 *
 * vendor/external/pes-151/ is a fork of the Luraph v15 devirtualizer extended
 * for the v15.2 layout (outer factory owns the opcode arrays, a numeric-seed
 * maker returns the VM closure directly — see pes-vmmap/pes_driver comments).
 * The older vendor/luraph-v15 engine and the 2zvh native lifter target the
 * v15/v15.1 closure-maker layout and miss v15.2 builds, which is why those
 * samples used to end at the static peel.
 *
 * Safety model (same containment class as src/luraph-rust.js):
 *   • the sample runs only inside the vendored offline Luau harness
 *     (pes-envlog), never against Roblox or any live service (--fetch-http
 *     is never passed, so no payload is downloaded or executed);
 *   • the CLI is spawned hardened (env-sanitized + allowlisted tool paths,
 *     wall-clock kill, output-capped) in a throwaway temp dir;
 *   • output is accepted only if it parses with the bundled Luau AST parser,
 *     differs from the input, and carries no NUL trace internals.
 *
 * Completeness is never taken on faith: pes's own driver falls back to a
 * behaviour trace when its lift has incomplete markers, so we re-classify
 * the emitted file conservatively (incomplete-lift markers, ENVLOG TRACE
 * header, unlifted counts in the diagnostics). Anything short of a clean
 * lift is returned with complete:false and phase 'partial'/'trace' so the
 * pipeline can keep it as an honest partial instead of claiming source.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { spawnHardened } from './security.js';
import { resolveLuauBinary, astValid, ensureExecutable } from './luraph-rust.js';
import { isProbeOnlyTrace } from './validate.js';
import { logger } from './logger.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR_DIR = path.join(ROOT, 'vendor', 'external', 'pes-151');
const ENTRY = path.join(VENDOR_DIR, 'pesfuscator.js');
const EXE_SUFFIX = process.platform === 'win32' ? '.exe' : '';

let _probe = null;

function findPython() {
  for (const bin of ['python3', 'python', 'py']) {
    try {
      const args = bin === 'py' ? ['-3', '-V'] : ['-V'];
      const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 5000 });
      if (r.status === 0) return bin;
    } catch { /* try next */ }
  }
  return null;
}

/**
 * Bundled pes Luau binaries are Windows builds (pes-runner.exe /
 * pes-parser.exe). On non-Windows hosts resolve the patched builds from the
 * 2zvh vendor tree (or LUAU_BIN / LUAU_AST_BIN overrides) instead — pes's
 * harness honours both env vars.
 */
function resolvePesLuau() {
  const runner = [
    process.env.LUAU_BIN,
    process.platform === 'win32' ? path.join(VENDOR_DIR, 'bin', `pes-runner${EXE_SUFFIX}`) : null,
    process.platform === 'win32' ? path.join(VENDOR_DIR, 'bin', `pes-vector${EXE_SUFFIX}`) : null,
    resolveLuauBinary('luau'),
  ].filter(Boolean).find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
  const parser = [
    process.env.LUAU_AST_BIN,
    process.platform === 'win32' ? path.join(VENDOR_DIR, 'bin', `pes-parser${EXE_SUFFIX}`) : null,
    process.platform === 'win32' ? path.join(VENDOR_DIR, 'bin', `pes-vector-parser${EXE_SUFFIX}`) : null,
    resolveLuauBinary('luau-ast'),
  ].filter(Boolean).find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
  return { runner: runner ? ensureExecutable(runner) : null, parser: parser ? ensureExecutable(parser) : null };
}

/** Availability probe — cached. Checks entry point, Python and Luau tools. */
export function probePes152() {
  if (_probe) return _probe;
  let reason = 'ok';
  const { runner, parser } = resolvePesLuau();
  if (!fs.existsSync(ENTRY)) reason = 'vendored pes-151 entry point missing';
  else if (!findPython()) reason = 'python3 not available on host';
  else if (!runner || !parser) reason = 'no runnable Luau runtime/parser for this platform (set LUAU_BIN / LUAU_AST_BIN)';
  _probe = { available: reason === 'ok', reason, luauBin: runner, luauAstBin: parser };
  if (_probe.available) logger.info(null, '[pes-152] vendored Luraph v15.2 engine ready');
  else logger.warn(null, `[pes-152] unavailable: ${reason}`);
  return _probe;
}

/** Strip pes's advertising header block (decorateFile) when present. */
function stripPesHeader(code) {
  const lines = code.split('\n');
  if (
    lines.length > 4
    && /pespatron|PESFUSCATOR \/ ENVLOGGER/i.test(lines[0] || '')
    && /^--\s*=+\s*$/.test(lines[1] || '')
  ) {
    return lines.slice(4).join('\n').replace(/^\s*\n+/, '');
  }
  return code;
}

/** Conservative completeness classification, mirroring pes-driver's own
 *  incompleteLift() markers plus its trace header and unlifted counts. */
export function classifyPesOutput(code, diagnostics) {
  const text = String(code || '');
  const fnM = /(\d+) functions?, (\d+) unlifted/.exec(diagnostics || '');
  const functions = fnM ? Number(fnM[1]) : null;
  const unlifted = fnM ? Number(fnM[2]) : null;
  const incomplete =
    /error\s*\(\s*["']devirt:/i.test(text)
    || /__DEVIRT_CHILD__\s*\(/.test(text)
    || /symbolic\s+(?:value|key)\s+store into\s+proto array/i.test(text)
    || /PARTIAL LIFT: incomplete/i.test(text);
  const isTrace = /ENVLOG TRACE: behavior only/i.test(text) || /not devirtualized source/i.test(text);
  if (isTrace) return { complete: false, phase: 'trace', functions, unlifted };
  if (incomplete || (unlifted !== null && unlifted > 0)) {
    return { complete: false, phase: 'partial', functions, unlifted };
  }
  if (functions !== null && functions > 0 && unlifted === 0) {
    return { complete: true, phase: 'devirt', functions, unlifted };
  }
  // No trustworthy lift counts in the diagnostics — never claim complete.
  return { complete: false, phase: 'partial', functions, unlifted };
}

/**
 * Run the vendored v15.2 devirtualizer once, bounded by timeoutMs.
 * @returns {Promise<null | { code, complete, phase, functions, unlifted,
 *   verification, how, elapsedMs, diagnostics }>}
 *   null when unavailable/no output/invalid — caller falls through.
 */
export async function runPes152(sampleText, {
  timeoutMs = 90_000,
  version = 'v15.2',
} = {}) {
  const probe = probePes152();
  if (!probe.available) return null;

  // Below ~3s there is no room to spawn, trace and write a result; return
  // immediately instead of launching a child that is guaranteed to be killed.
  if (timeoutMs < 3_000) return null;
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'bx-pes152-'));
  const inputPath = path.join(dir, 'input.lua');
  const outputPath = path.join(dir, 'output.luau');
  await fsp.writeFile(inputPath, sampleText, { mode: 0o600 });
  const started = Date.now();
  try {
    // pes's --timeout is enforced inside the child (deadline checks are not
    // pre-emptive), and the child still needs a few seconds afterwards to
    // write its trace/lift output and clean up. Give the child's own deadline
    // a grace margin below the parent's wall-clock kill so a deadline-limited
    // run can still produce its result instead of always being killed with
    // nothing. The old formula (Math.max(20, ...)) also exceeded tiny parent
    // budgets outright.
    const GRACE_S = 5;
    const totalS = Math.max(3, Math.floor((timeoutMs - 1_000) / 1000) - GRACE_S);
    const budgetS = Math.min(totalS, Math.max(4, Math.floor(totalS * 0.4)));
    const args = [
      ENTRY, inputPath,
      '-o', outputPath,
      '--timeout', String(totalS),
      '--budget', String(budgetS),
      '--max-runs', '8',
      '--devirt-rounds', '200',
      '--fast',
    ];
    const proc = await spawnHardened(process.execPath, args, {
      cwd: dir,
      timeoutMs,
      maxBuffer: 64 * 1024 * 1024,
      label: 'luraph152-pes',
      extraEnv: {
        LUAU_BIN: probe.luauBin,
        LUAU_AST_BIN: probe.luauAstBin,
        // Only pass PYTHON_BIN through when the host already configured it
        // (Docker does). Inventing a default breaks pes's Python resolver
        // on hosts where `python3` is a stub/launcher (observed here).
        ...(process.env.PYTHON_BIN ? { PYTHON_BIN: process.env.PYTHON_BIN } : {}),
        PYTHONDONTWRITEBYTECODE: '1',
      },
    });
    const elapsedMs = Date.now() - started;
    const diagnostics = `${proc.stdout || ''}\n${proc.stderr || ''}`;
    if (proc.killed) {
      logger.warn({ elapsedMs }, 'pes-152 timed out');
      return null;
    }
    let code = null;
    try {
      const st = await fsp.stat(outputPath);
      if (st.isFile() && st.size > 0 && st.size <= 32 * 1024 * 1024) {
        code = await fsp.readFile(outputPath, 'utf8');
      }
    } catch { /* no output file */ }
    if (!code || code.includes('\0') || code === sampleText) {
      logger.warn({
        exitCode: proc.code, killed: proc.killed, elapsedMs,
        tail: diagnostics.slice(-1200),
      }, 'pes-152 produced no source candidate');
      return null;
    }
    code = stripPesHeader(code);
    const validated = await astValid(code);
    if (!validated) {
      logger.warn({ bytes: Buffer.byteLength(code), elapsedMs }, 'pes-152 output failed Luau AST validation');
      return null;
    }
    // A behaviour trace that only contains Luraph's injected anti-analysis
    // probe suite (Folder/ScreenGui/Frame/Path2D, empty task callbacks,
    // signal touch tests) is not partial payload recovery — discard it so the
    // pipeline falls through instead of keeping probe noise as the partial.
    if (isProbeOnlyTrace(code)) {
      logger.info({ bytes: Buffer.byteLength(code), elapsedMs }, 'pes-152 output is only the Luraph probe suite; discarding');
      return null;
    }
    const { complete, phase, functions, unlifted } = classifyPesOutput(code, diagnostics);
    const verification = { status: 'verified', lang: 'luau', detail: 'Luau syntax OK (bundled Luau AST parser)' };
    return {
      code,
      complete,
      phase,
      functions: functions || 0,
      unlifted: unlifted ?? 0,
      verification,
      elapsedMs,
      diagnostics: diagnostics.slice(-2000),
      how: complete
        ? `vendored pes-151 Luraph ${version} CFG+SSA lift (${functions} functions, 0 unlifted, ${elapsedMs}ms)`
        : `vendored pes-151 produced a ${phase} result (${functions ?? '?'} functions, ${unlifted ?? '?'} unlifted, ${elapsedMs}ms) — not complete source`,
    };
  } catch (e) {
    logger.warn({ error: e?.message || String(e) }, 'pes-152 invocation failed');
    return null;
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
