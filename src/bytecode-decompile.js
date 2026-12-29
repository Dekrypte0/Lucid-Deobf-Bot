/**
 * Bytecode decompiler bridge (v2.14.0 jte-lift era → standalone module).
 *
 * `decompileLuaBytecode(buf)` lifts recovered load()-bytecode into readable
 * text. Contract with the pipeline: when the jailed run captures a chunk
 * that is bytecode (not source), the pipeline hands the buffer here before
 * falling back to the disassembly listing.
 *
 * Tiers:
 *   1. jte-lift vendored binary (when present),
 *   2. native static disassembly — `luac -l -l` (Lua 5.3/5.4 bytecode) or
 *      `luajit -bl` (LuaJIT bytecode) — always available via vendor/runtimes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnHardened } from './security.js';
import { jteDecompile, jteBinaryPresent } from './jte-lift.js';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUNTIMES = path.join(HERE, '..', 'vendor', 'runtimes');

function luaSignature(buf) {
  const head = buf.subarray(0, 12);
  if (head[0] !== 0x1b || head[1] !== 0x4c) return null; // 0x1B 'L'
  if (head[2] === 0x75 && head[3] === 0x61) { // "ua" — standard Lua: 1b 4c 75 61 <version>
    const v = head[4];
    if (v === 0x51 || v === 0x52 || v === 0x53 || v === 0x54) return `lua5.${v - 0x50}`;
    return `lua-${v}`;
  }
  if (head[2] === 0x4a) { // 'J' — LuaJIT: 1b 4c 4a <version>
    const v = head[3];
    if (v === 0x51 || v === 0x52) return 'luajit';
    return 'luajit-2.0';
  }
  const v = head[2];
  if (v === 0x51 || v === 0x52) return 'luajit';
  if (v === 0x53 || v === 0x54) return `lua5.${v - 0x50}`;
  return `lua-${v}`;
}

function disasmListing(buf, variant, capMs = 20_000) {
  const tmp = path.join(RUNTIMES, `.disasm-${process.pid}-${Date.now()}.out`);
  const inTmp = path.join(RUNTIMES, `.disasm-${process.pid}-${Date.now()}.bin`);
  try {
    fs.mkdirSync(RUNTIMES, { recursive: true });
    fs.writeFileSync(inTmp, buf);
    let cmd = null;
    if (variant === 'luajit' || variant === 'luajit-2.0') {
      const b = path.join(RUNTIMES, 'luajit', 'luajit');
      if (!fs.existsSync(b)) return null;
      cmd = { bin: b, args: ['-bl', inTmp] };
    } else if (variant === 'lua5.3' || variant === 'lua5.4') {
      const b = path.join(RUNTIMES, variant, 'luac');
      if (!fs.existsSync(b)) return null;
      cmd = { bin: b, args: ['-l', '-l', inTmp] };
    }
    if (!cmd) return null;
    return { cmd, tmp: inTmp, out: tmp };
  } catch (e) {
    return null;
  }
}

/**
 * @returns {Promise<{ok:boolean, code?:string, how?:string, error?:string}|null>}
 */
export async function decompileLuaBytecode(buf, { filename = 'recovered.luac', timeoutMs = 60_000 } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) return null;
  const variant = luaSignature(buf);
  if (!variant) return { ok: false, error: 'not Lua bytecode (bad signature)' };

  // Tier 1 — jte-lift vendored binary
  try {
    if (jteBinaryPresent()) {
      const r = await jteDecompile(buf, { filename, timeoutMs });
      if (r && (r.code || r.output)) {
        return { ok: true, code: String(r.code || r.output), how: 'jte bytecode lift (vendored)' };
      }
    }
  } catch { /* fall to static listing */ }

  // Tier 2 — native static disassembly (5.3/5.4/luajit listings)
  const job = disasmListing(buf, variant, timeoutMs);
  if (!job) return { ok: false, error: `no static disassembler for ${variant}` };
  try {
    const r = await spawnHardened(job.cmd.bin, job.cmd.args, { timeoutMs: Math.min(timeoutMs, 30_000), label: 'bc-disasm', maxBuffer: 64 * 1024 * 1024 });
    const out = String(r.stdout || '');
    if (!out.trim()) return { ok: false, error: `disassembly empty (exit ${r.code})` };
    return { ok: true, code: `-- disassembly (${variant}) — recovered bytecode listing\n` + out, how: `static disassembly (${variant})` };
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 200) };
  } finally {
    try { fs.unlinkSync(job.tmp); } catch { /* best-effort */ }
  }
}


