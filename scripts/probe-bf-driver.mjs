/**
 * v14.7 wire driver probe — build a jail-runnable driver from the unwrapped
 * VM chunk + bytecode data, run it through harvestConstants, report captures.
 * Usage: node scripts/probe-bf-driver.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { harvestConstants } from '../src/harvest.js';
import { transformLuauToLua, repairInvalidEscapes } from '../src/luau-shim.js';

const HERE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ROOT = HERE;
const VM = fs.readFileSync(path.join(ROOT, 'var', 'external', 'bf-vmchunk.lua'), 'utf8');
const DATA = fs.readFileSync(path.join(ROOT, 'var', 'external', 'bf-data.bin'));
const MODE = process.env.BF_ARG || 'raw'; // raw | buf | both

const esc = (s) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\0/g, '\\0').replace(/"/g, '\\"').replace(/'/g, "\\'");
// binary-safe escape: every byte 0-255 as a zero-padded \ddd (3 digits —
// unambiguous: \005 + \051 can never merge into \0055)
const binEsc = (buf) => {
  let out = '';
  for (const b of buf) {
    if (b === 0x5c) out += '\\\\';
    else if (b === 0x27) out += "\\'";
    else if (b === 0x22) out += '\\"';
    else if (b === 0x0a) out += '\\n';
    else if (b === 0x0d) out += '\\r';
    else if (b >= 32 && b < 127) out += String.fromCharCode(b);
    else out += '\\' + String(b).padStart(3, '0');
  }
  return out;
};

const dataStr = binEsc(DATA);
// the VM chunk is Luau source — transform to Lua 5.x syntax so fengari's
// loadstring accepts it (+=/continue stripped, escapes repaired); generalized
// iteration is handled at runtime by the patched fengari OP_TFORCALL
const vmT = transformLuauToLua(VM);
const vmRep = repairInvalidEscapes(vmT);
const VM_LUA = vmRep.code;
console.log('vm source:', VM.length, '→ transformed', VM_LUA.length, 'chars | data escaped:', dataStr.length, 'chars');

let argExpr;
if (MODE === 'raw') argExpr = 'BXDATA';
else if (MODE === 'buf') argExpr = 'buffer.fromstring(BXDATA)';
else argExpr = 'BXDATA';

const driver = [
  'local BXVM = [======[' + VM_LUA + ']======];',
  'local BXDATA = "' + dataStr + '";',
  'local fn = loadstring(BXVM);',
  'if type(fn) ~= "function" then error("vm chunk failed to load") end',
  'local ok, err = pcall(fn, ' + argExpr + ');',
  'local bxdrvmark = string.format("bxdrv:%s:%s", tostring(ok), tostring(err));', // format → sink capture
  'return ok',
].join('\n');

const tmp = path.join(ROOT, 'var', 'external', 'bf-driver.lua');
fs.writeFileSync(tmp, driver);
console.log('driver written:', tmp, '(' + driver.length, 'chars) — arg mode:', MODE);

const t0 = Date.now();
const r = await harvestConstants(tmp, { timeoutMs: Number(process.env.BF_TIMEOUT || 120_000), budget: Number(process.env.BX_BUDGET || 0) || null });
const dt = ((Date.now() - t0) / 1000).toFixed(1);
if (!r.ok) {
  console.log('HARVEST FAILED:', (r.error || '').slice(0, 400));
  process.exit(1);
}
console.log(`ok=${r.ok} ran=${r.ran} strings=${(r.strings || []).length} chunks=${(r.chunks || []).length} in ${dt}s`);
console.log('runError:', (r.runError || '(none)').slice(0, 300));
const log = (r.log || []).slice(-12);
for (const l of log) console.log('  |', String(l).slice(0, 200));
if ((r.strings || []).length) {
  const interesting = r.strings.filter((s) => s.length >= 4 && !/^[A-Za-z0-9+/=]{40,}$/.test(s));
  console.log('sample strings:', JSON.stringify(interesting.slice(0, 15)));
  fs.writeFileSync(path.join(ROOT, 'var', 'external', 'bf-driver-strings.txt'), r.strings.join('\n---\n'));
}
if ((r.chunks || []).length) console.log('chunk sizes:', r.chunks.map((c) => c.length).slice(0, 10));
