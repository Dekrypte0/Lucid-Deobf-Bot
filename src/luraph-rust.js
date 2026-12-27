/**
 * Runner for the vendored 2zvh native Luraph VM lifter.
 *
 * Unlike the generic BypassX static rewrite, this engine captures the VM in
 * the bundled offline Luau harness, symbolically lifts its CFG/SSA and emits
 * readable Luau. It never executes the input on the host or contacts Roblox.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnHardened } from './security.js';
import { logger } from './logger.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR_ROOT = path.join(ROOT, 'vendor', 'external', '2zvh-luraph');
const LUAU_AST = path.join(VENDOR_ROOT, 'src', 'bin', 'linux-x86_64', 'luau-ast');
const BIN_CANDIDATES = [
  process.env.LURAPH_RUST_BIN,
  path.join(ROOT, 'bin', 'luraph-deob'),
  path.join(ROOT, 'var', 'engine', 'luraph-deob'),
  path.join(ROOT, 'vendor', 'external', '2zvh-luraph', 'src', 'native', 'target', 'release', 'luraph-deob'),
  '/app/bin/luraph-deob',
].filter(Boolean);
let cached = null;

export function probeLuraphRust() {
  if (cached) return cached;
  const binary = BIN_CANDIDATES.find((p) => {
    try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; }
  }) || null;
  const runtimeOk = fs.existsSync(path.join(VENDOR_ROOT, 'src', 'runtime', 'envlog.luau'))
    && fs.existsSync(path.join(VENDOR_ROOT, 'src', 'bin', 'linux-x86_64', 'luau'))
    && fs.existsSync(LUAU_AST);
  cached = {
    available: Boolean(binary && runtimeOk),
    binary,
    reason: !binary ? 'native Luraph VM binary not built' : !runtimeOk ? 'vendored Luau runtime files missing' : 'ok',
  };
  return cached;
}

async function astValid(source) {
  const input = path.join(os.tmpdir(), `bx-luraph-check-${process.pid}-${Date.now()}.luau`);
  try {
    await fsp.writeFile(input, source, { mode: 0o600 });
    const result = await spawnHardened(LUAU_AST, [input], {
      cwd: VENDOR_ROOT,
      timeoutMs: 30_000,
      maxBuffer: 64 * 1024 * 1024,
      label: 'luraph-luau-ast-check',
    });
    return result.code === 0;
  } catch {
    return false;
  } finally {
    await fsp.rm(input, { force: true }).catch(() => {});
  }
}

/**
 * Run the native VM lifter. Accept only a completed, zero-unlifted CFG/SSA
 * result as full recovery; behavior traces and partial lifts are returned with
 * complete:false so the caller may compare/fall through to other engines.
 */
export async function runLuraphRust(sampleText, {
  timeoutMs = 70_000,
  version = 'v15.1',
  verbose = false,
} = {}) {
  const probe = probeLuraphRust();
  if (!probe.available) return null;
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'bx-luraph-vm-'));
  const inputPath = path.join(dir, 'input.lua');
  const outputPath = path.join(dir, 'output.luau');
  await fsp.writeFile(inputPath, sampleText, { mode: 0o600 });
  const started = Date.now();
  try {
    const timeoutS = Math.max(20, Math.min(50, Math.floor(timeoutMs / 1000) - 5));
    const args = [
      inputPath, '--output', outputPath,
      '--timeout', String(timeoutS),
      '--budget', String(Math.max(12, Math.floor(timeoutS * 0.55))),
      '--max-runs', '8',
      '--devirt-rounds', '200',
      ...(verbose ? ['--verbose'] : []),
      '--json',
    ];
    const proc = await spawnHardened(probe.binary, args, {
      cwd: VENDOR_ROOT,
      timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
      label: 'luraph-rust-vm',
    });
    const lines = `${proc.stdout || ''}\n${proc.stderr || ''}`.split(/\r?\n/);
    const events = [];
    for (const line of lines) {
      try { events.push(JSON.parse(line)); } catch { /* progress text */ }
    }
    const done = events.findLast((e) => e?.event === 'done') || null;
    const error = events.findLast((e) => e?.event === 'error') || null;
    let unliftedDetails = lines
      .filter((line) => /lifting closure .* failed:/.test(line))
      .map((line) => line.replace(/\u001b\[[0-9;]*m/g, '').trim())
      .slice(-20);
    let code = null;
    let outputStat = null;
    let outputReadError = null;
    try {
      const stat = await fsp.stat(outputPath);
      outputStat = { bytes: stat.size, isFile: stat.isFile() };
      if (stat.isFile() && stat.size > 0 && stat.size <= 32 * 1024 * 1024) code = await fsp.readFile(outputPath, 'utf8');
      else outputReadError = 'output is empty, not a regular file, or above 32 MiB';
    } catch (e) {
      outputReadError = `${e?.code || 'ERROR'}: ${e?.message || e}`;
    }
    if (code) {
      const markers = code.split(/\r?\n/).filter((line) => line.includes('error(') && line.includes('devirt:'));
      if (markers.length) unliftedDetails = markers.slice(-20).map((line) => line.trim());
    }
    if (!code || code.includes('\0') || code === sampleText) {
      logger.warn({
        exitCode: proc.code,
        killed: proc.killed,
        outputPath,
        outputStat,
        outputReadError,
        error: error?.message || null,
        events: events.filter((e) => e?.event === 'stage' || e?.event === 'done').slice(-8),
        stderr: String(proc.stderr || '').slice(-1800),
      }, 'native Luraph VM did not emit a source candidate');
      return null;
    }
    const validated = await astValid(code);
    if (!validated) {
      logger.warn({ bytes: Buffer.byteLength(code), sample: code.slice(0, 240) }, 'native Luraph output failed Luau AST validation');
      return null;
    }
    const verification = { status: 'verified', lang: 'luau', detail: 'Luau syntax OK (bundled Luau AST parser)' };
    const runStatus = done?.trace ? 'trace-only' : 'devirtualized';
    const complete = Boolean(done && !done.trace && Number(done.unlifted ?? 0) === 0 && Number(done.functions ?? 0) > 0);
    const elapsedMs = Date.now() - started;
    return {
      code,
      complete,
      phase: done?.trace ? 'trace' : 'devirt',
      functions: Number(done?.functions || 0),
      unlifted: Number(done?.unlifted || 0),
      unliftedDetails,
      runStatus,
      error: error?.message || null,
      elapsedMs,
      verification,
      how: complete
        ? `native Luraph ${version} CFG/SSA VM lift (${done.functions} functions, ${elapsedMs}ms)`
        : `native Luraph VM produced only ${runStatus} or an incomplete lift (${done?.functions || 0} functions, ${done?.unlifted ?? 'unknown'} unlifted, ${elapsedMs}ms)`,
    };
  } catch (error) {
    logger.warn({ error: error?.message || String(error) }, 'native Luraph VM invocation failed');
    return null;
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
