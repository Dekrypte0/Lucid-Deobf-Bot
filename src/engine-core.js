/**
 * Engine core v0.13.0 — the 100x engine layer.
 *
 * The v0.12.0 bridge (engine.js) only ever exercised two of the Rust core's
 * doors: `lua deobfuscate --family` and `auto --max-depth 6 --capture-stages`.
 * This module opens the rest of the surface and orchestrates them as one
 * playbook:
 *
 *   • luaDetect       — `lua detect --json`: dialect + header fields (routing)
 *   • luaDecompile    — `lua decompile`: real bytecode (5.1/5.2/5.3/5.4/LuaJIT/
 *                       Luau) back to source, with --opcode-map/--build-id for
 *                       build-keyed Luau VMs and rich --emit bundles
 *   • luaPeelDeep     — targeted peel + --metadata-pack-4 bundle (adds
 *                       confidence, opcode-coverage and DECRYPTION-KEYS — the
 *                       keys feed our own static decryptors)
 *   • chainRun        — `chain --chain auto:10 --capture-stages --timings`:
 *                       the registry-driven orchestrator driven two levels
 *                       deeper than the old auto:6, every stage mirrored
 *   • sweepPlan       — prioritized per-family sweep matrix (affinity lists
 *                       instead of the fixed 14-family loop)
 *   • sweepParallel   — the same matrix executed as parallel pairs (the core
 *                       is concurrency-bounded at 2 locally / 4 on the VPS, so
 *                       pairs keep both slots hot and halve wall time)
 *   • extractSemver   — parse "… 0.12.0 …" out of the core banner
 *
 * Everything goes through spawnHardened (NO_NETWORK, env scrub) into 0700
 * workdirs exactly like engine.js — same jail, more doors.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { CONFIG, ensureVarDir } from './config.js';
import { logger } from './logger.js';
import { spawnHardened } from './security.js';
import { ENGINE_CORE_VERSION } from './engine-version.js';
import { walkDir, pickCodeFiles, cleanupWorkDir } from './engine.js';

export { ENGINE_CORE_VERSION };

const QUIET = ['--json', '--quiet', '--progress', 'never'];

function freshDirs() {
  const workDir = ensureVarDir(`run/${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const inputDir = path.join(workDir, 'in');
  const outDir = path.join(workDir, 'out');
  fs.mkdirSync(inputDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
  return { workDir, inputDir, outDir };
}

async function runCore(args, { cwd, timeoutMs, label }) {
  const p = CONFIG.enginePath || path.join(CONFIG.varDir, 'engine', 'bypassx-deobf');
  if (!fs.existsSync(p)) return { code: 1, stdout: '', stderr: 'engine binary missing' };
  try {
    return await spawnHardened(p, args, { cwd, timeoutMs, label });
  } catch (e) {
    return { code: 1, stdout: '', stderr: String(e?.message || e) };
  }
}

// extractSemver / composeVersion live in engine-version.js (zero-dep module,
// shared with engine.js without an import cycle).

/**
 * `lua detect` — dialect + header fields as JSON. Used to route bytecode
 * chunks (real 5.1/5.2/5.3/5.4/LuaJIT/Luau bytecode) into luaDecompile instead
 * of wasting a peel on them.
 */
export async function luaDetect(inputPath, { timeoutMs = 30_000 } = {}) {
  const dirs = freshDirs();
  try {
    const r = await runCore(['lua', 'detect', inputPath, '--json', '--quiet', '--progress', 'never'],
      { cwd: dirs.inputDir, timeoutMs, label: 'lua detect' });
    if (r.code !== 0) return { ok: false, stderr: r.stderr.slice(0, 300) };
    let parsed = null;
    try {
      const txt = r.stdout.trim();
      const start = txt.indexOf('{');
      parsed = JSON.parse(txt.slice(start >= 0 ? start : 0));
    } catch { /* stdout may carry logs before the JSON */ }
    return { ok: true, info: parsed, raw: r.stdout.slice(0, 4000) };
  } finally {
    await fsp.rm(dirs.workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * `lua decompile` — compiled chunk → source (optionally build-keyed via an
 * exact Luau opcode map). emit kinds: source, disasm, ast, cfg, ir, manifest,
 * sourcemap, symbols, strings, imports, signatures, report.
 */
export async function luaDecompile(inputPath, {
  opcodeMapPath = null, buildId = null, emit = null, timeoutMs = CONFIG.engineTimeoutMs,
} = {}) {
  return await _runLuaDecompile(inputPath, { opcodeMapPath, buildId, emit, timeoutMs });
}

export async function _runLuaDecompile(inputPath, {
  opcodeMapPath = null, buildId = null, emit = null, timeoutMs = CONFIG.engineTimeoutMs,
} = {}) {
  const dirs = freshDirs();
  const outFile = path.join(dirs.outDir, 'decompiled.lua');
  const args = ['lua', 'decompile', inputPath, '-o', outFile, '--force', ...QUIET];
  if (emit) args.push('--emit', emit);
  if (opcodeMapPath) args.push('--opcode-map', opcodeMapPath);
  if (buildId) args.push('--build-id', buildId);
  try {
    const r = await runCore(args, { cwd: dirs.inputDir, timeoutMs, label: 'lua decompile' });
    const all = await walkDir(dirs.outDir);
    const files = pickCodeFiles(all);
    const ok = r.code === 0 && files.length > 0;
    const result = { ok, files, all, exitCode: r.code, stderr: r.stderr.slice(0, 400), workDir: dirs.workDir };
    if (!ok) await fsp.rm(dirs.workDir, { recursive: true, force: true }).catch(() => {});
    return result;
  } catch (e) {
    await fsp.rm(dirs.workDir, { recursive: true, force: true }).catch(() => {});
    return { ok: false, files: [], all: [], exitCode: 1, stderr: String(e?.message || e).slice(0, 300), workDir: null };
  }
}

/**
 * Targeted peel + the pack-4 metadata bundle. The bundle's decryption-keys
 * artifact (confidence + opcode-coverage + keys) is what our static
 * decryptors consume on the hard VM builds.
 */
export async function luaPeelDeep(inputPath, family, { timeoutMs = CONFIG.engineTimeoutMs } = {}) {
  const dirs = freshDirs();
  const outFile = path.join(dirs.outDir, 'recovered.lua');
  const args = ['lua', 'deobfuscate', inputPath, '--family', family, '--out', outFile,
    '--i-have-authorization', '--force', '--metadata-pack-4', ...QUIET];
  try {
    const r = await runCore(args, { cwd: dirs.inputDir, timeoutMs, label: `lua peel-deep ${family}` });
    const all = await walkDir(dirs.outDir);
    const files = pickCodeFiles(all);
    const bundle = all.filter((f) => /\.(json|toml|yaml|yml)$/i.test(f.name) || /metadata|keys|report/i.test(f.name));
    const ok = r.code === 0 && (files.length > 0 || bundle.length > 0);
    const result = { ok, files, bundle, all, exitCode: r.code, stderr: r.stderr.slice(0, 400), workDir: dirs.workDir };
    if (!ok) await fsp.rm(dirs.workDir, { recursive: true, force: true }).catch(() => {});
    return result;
  } catch (e) {
    await fsp.rm(dirs.workDir, { recursive: true, force: true }).catch(() => {});
    return { ok: false, files: [], bundle: [], all: [], exitCode: 1, stderr: String(e?.message || e).slice(0, 300), workDir: null };
  }
}

/**
 * `chain` — the registry-driven orchestrator. Chain specs: 'auto:8' (default),
 * 'auto:10' (two levels deeper than the old bridge), or explicit pass lists
 * like 'lua.deob,js.deob'. --capture-stages mirrors every pass's byte-exact
 * output under <out>/NN-<pass>/ — that mirror is what envelope extraction and
 * the L2 chunk feed consume.
 */
export async function chainRun(inputPath, { chain = 'auto:10', timeoutMs = CONFIG.engineTimeoutMs } = {}) {
  const dirs = freshDirs();
  const args = ['chain', inputPath, '-o', dirs.outDir, '--chain', chain,
    '--capture-stages', '--timings', ...QUIET];
  try {
    const r = await runCore(args, { cwd: dirs.inputDir, timeoutMs, label: `chain ${chain}` });
    const all = await walkDir(dirs.outDir);
    const files = pickCodeFiles(all);
    const stages = all
      .filter((f) => /\/(\d+)-([^/]+)\//.test(f.path))
      .map((f) => ({ name: f.name, path: f.path, size: f.size, stage: (f.path.match(/\/(\d+)-([^/]+)\//) || [])[2] || null }));
    const ok = r.code === 0 && files.length > 0;
    const result = { ok, files, all, stages, exitCode: r.code, stderr: r.stderr.slice(0, 400), workDir: dirs.workDir };
    if (!ok) await fsp.rm(dirs.workDir, { recursive: true, force: true }).catch(() => {});
    return result;
  } catch (e) {
    await fsp.rm(dirs.workDir, { recursive: true, force: true }).catch(() => {});
    return { ok: false, files: [], all: [], stages: [], exitCode: 1, stderr: String(e?.message || e).slice(0, 300), workDir: null };
  }
}

/**
 * Prioritized sweep matrix — per detected family, the engine families most
 * likely to actually peel it (shape-affinity from corpus runs), instead of the
 * old fixed 14-family loop that wasted the budget on distant relatives first.
 */
export const SWEEP_MATRIX = {
  luraph: ['luraph', 'psu', 'moonsec-v3', 'prometheus'],
  tokrascript: ['luraph', 'psu', 'prometheus'],
  moonsec_v3: ['moonsec-v3', 'moonsec-v2', 'moonsec-v1'],
  moonsec_v2: ['moonsec-v2', 'moonsec-v3', 'moonsec-v1'],
  moonsec_v1: ['moonsec-v1', 'moonsec-v2'],
  ironbrew2: ['ironbrew2', 'aztup-brew'],
  ironbrew1: ['aztup-brew', 'ironbrew2'],
  prometheus: ['prometheus', 'wearedevs', 'boronide'],
  wearedevs: ['wearedevs', 'prometheus', 'ironbrew2'],
  hercules: ['hercules', 'dark-sec', 'boronide'],
  darksec: ['dark-sec', 'hercules'],
  psu: ['psu', 'luraph', 'moonsec-v3'],
  boronide: ['boronide', 'dark-sec', 'hercules'],
  luaobfuscator_com: ['luaobfuscator-com', 'luraph', 'moonsec-v3'],
  slua: ['slua'],
  // v2.38.0 — Obfuscator-Samples corpus family affinities (from the corpus
  // deep-run: handler-table VMs share shapes with these engine families)
  goofyscator: ['luraph', 'psu', 'moonsec-v3'],
  '2hbj': ['slua', 'moonsec-v2', 'ironbrew2'],
  synapse: ['hercules', 'psu', 'luraph'],
  '77fuscator': ['prometheus', 'wearedevs'],
  leakd: ['psu', 'prometheus'],
  centurion: ['psu', 'prometheus'],
  moonveil: ['moonsec-v3', 'moonsec-v2'],
  luaq: ['luraph', 'psu'],
  luast: ['luraph', 'moonsec-v3'],
  obscura: ['moonsec-v3', 'luraph', 'psu'],
  asteria: ['prometheus', 'moonsec-v2', 'luraph'],
  dexfuscator: ['moonsec-v2', 'prometheus', 'luraph'],
  galactic: ['luraph', 'psu', 'moonsec-v3'],
  devlyx: ['moonsec-v2', 'luraph', 'psu'],
  arabfuscator: ['prometheus', 'moonsec-v1', 'luraph'],
  buluark: ['luraph', 'psu', 'prometheus'],
  catph: ['moonsec-v2', 'luraph'],
  jayfuscator: ['luraph', 'psu', 'prometheus'],
  lps: ['ironbrew2', 'aztup-brew', 'luraph'],
  ligtray: ['luraph', 'moonsec-v3', 'psu'],
  lunr: ['prometheus', 'luraph', 'psu'],
  realvux: ['luraph', 'psu', 'moonsec-v3'],
  wynfuscate: ['moonsec-v2', 'prometheus', 'luraph'],
};

/** Ordered sweep plan for a detection id (falls back to the full family list). */
export function sweepPlan(detectedId, exclude = null) {
  const full = ['luraph', 'moonsec-v3', 'moonsec-v2', 'moonsec-v1', 'ironbrew2', 'aztup-brew',
    'prometheus', 'hercules', 'boronide', 'dark-sec', 'luaobfuscator-com', 'psu',
    'wearedevs', 'slua'];
  const plan = SWEEP_MATRIX[detectedId] || full;
  const rest = full.filter((f) => !plan.includes(f));
  const ordered = [...plan, ...rest];
  return exclude ? ordered.filter((f) => f !== exclude) : ordered;
}

export { cleanupWorkDir };
