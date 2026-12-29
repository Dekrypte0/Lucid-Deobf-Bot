/**
 * v2.33.0 "100x" update — external harness devirtualizer adapter.
 *
 * Vendored tool: `vendor/harness-v15/` (Deobfuscator-Luraph-V15 lineage —
 * 210★ caomod2077 engine, researched + vendored 2026-12-12). Five stages:
 *   1. AST hooking (`luau-ast`) — maps the VM dispatch loop + closure makers,
 *      injects non-destructive telemetry hooks.
 *   2. Sandboxed simulation — runs inside the bundled offline Roblox emulator
 *      (`envlog.luau`); anti-tamper traps (LPH_CRASH) are attributed and the
 *      run re-enters along stable branches.
 *   3. Live constant decryption — lazy-encrypted constants resolved through
 *      the running Luau REPL (SCCP walker ↔ IPC).
 *   4. CFG & SSA lifting — dominator-tree loop reconstruction, if/elseif/else
 *      structuring, opaque-predicate pruning.
 *   5. Polish & naming — SSA webs → locals, Roblox-API-aware names,
 *      `luau` compile check.
 *
 * This cracks the VM-bytecode class builds the vendored static chains treat as
 * a ceiling: the payload only ever exists as encrypted VM bytecode, but the
 * harness watches it decrypt at runtime. Verified locally on the Samples
 * corpus hard set: Luraph v14.1 / v14.2 full source recovery (previously
 * static-picture class) and Centurion v6.2 real code (previously 64-sample
 * bytecode ceiling). Fully offline: bundled ELF luau/luau-ast binaries, no
 * network egress (spawnHardened strips env + NO_NETWORK=1).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { VENDOR_ROOT, findPython, isRunnableBinary } from './py-vendor.js';
import { spawnHardened } from './security.js';
import { verifyCode } from './validate.js';
import { inspectLiftText } from './lift-validation.js';
import { resolveBin } from './native-paths.js';

const TOOL_DIR = path.join(VENDOR_ROOT, 'harness-v15');
const DEOB = path.join(TOOL_DIR, 'deob.js');

let _available = undefined;
export function hasHarnessLift() {
  if (_available !== undefined) return _available;
  try {
    _available = Boolean(
      fs.existsSync(DEOB)
      && findPython()
      && isRunnableBinary(resolveBin(path.join(TOOL_DIR, 'bin'), 'luau'), ['-h'])
      && isRunnableBinary(resolveBin(path.join(TOOL_DIR, 'bin'), 'luau-ast'), [])
    );
  } catch {
    _available = false;
  }
  return _available;
}

/**
 * Shape normalizer: comments and whitespace stripped. The harness generic
 * trace reformats plain input almost verbatim — accepting that produced a
 * phantom peel layer (layers.js e2e + deobf-ack header-once regressions),
 * so a comment/whitespace-equal output is treated as passthrough.
 */
function luaShape(s) {
  return String(s || '')
    .replace(/--\[\[[\s\S]*?\]\]/g, ' ')
    .replace(/--[^\n]*/g, '')
    .replace(/\s+/g, '');
}

/**
 * Run the external harness devirtualizer over `source` (a Lua string).
 * Returns `{ ok, code, verification, how, meta }` or null.
 */
export async function deobfuscateHarnessLift(source, { filename = 'input.lua', timeoutMs = 150_000 } = {}) {
  if (!hasHarnessLift()) return null;
  const src = String(source || '');
  if (!src.trim()) return null;

  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'bx-harness-'));
  const inFile = path.join(dir, 'input.lua'); // tool accepts .lua/.luau/.txt only
  const outFile = path.join(dir, 'output.lua');
  try {
    await fsp.writeFile(inFile, src, { encoding: 'utf8', mode: 0o600 });

    // Scale the soft runtime budget with input size (README: ~1.6 MB ≈ 12 min
    // worst case); the hard cap stays the pipeline timeout.
    const bytes = Buffer.byteLength(src, 'utf8');
    const budgetSec = Math.max(30, Math.min(240, Math.round(bytes / 8000)));
    const perRunSec = Math.max(60, Math.round(timeoutMs / 1000) - 30);

    const r = await spawnHardened(
      process.execPath,
      [DEOB, inFile, '-o', outFile, '--timeout', String(perRunSec), '--budget', String(Math.min(budgetSec, perRunSec))],
      { cwd: TOOL_DIR, timeoutMs, label: 'harness-lift', maxBuffer: 16 * 1024 * 1024 }
    );
    if (!fs.existsSync(outFile)) return null;

    const out = await fsp.readFile(outFile, 'utf8');
    if (!out.trim() || out.trim() === src.trim()) return null;
    if (luaShape(out) === luaShape(src)) return null;

    // Environment-probe-only traces are the PC-R01 false win the luraph14x
    // chain already rejects — same guard here.
    const liftCheck = inspectLiftText(out);
    if (liftCheck && liftCheck.metrics && liftCheck.metrics.environmentProbeOnly) return null;

    const verification = verifyCode(out, { lang: 'lua', filename: 'harness-lift.lua' });
    return {
      ok: true,
      code: out,
      verification,
      how: 'harness devirt — hooked offline Luau sandbox (live constant decryption + SCCP CFG/SSA lift, VM removed)',
      meta: {
        detect: String(r.stderr || '').match(/\[\*\] obfuscator: ([^\n]+)/)?.[1] || null,
        stderrTail: String(r.stderr || '').trim().split('\n').slice(-3).join(' | ').slice(0, 200),
      },
    };
  } catch {
    return null;
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
