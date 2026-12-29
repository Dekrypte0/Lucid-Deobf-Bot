/**
 * Diagnose parse failures for the silent samples: original vs shim outputs.
 * Usage: node scripts/diag-parse.mjs <fixture-file>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fengari from 'fengari';
import * as shim from '../src/luau-shim.js';
import { safeToJsString } from '../src/fengari-safe.js';

const { lua, lauxlib, to_luastring } = fengari;
const HERE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const file = process.argv[2] || 'somecoolobfuscator-obf.lua';
const src = fs.readFileSync(path.join(HERE, 'test', 'fixtures', 'thirdparty', file), 'utf8');

const L = lauxlib.luaL_newstate();
function parses(s, tag) {
  const rc = lauxlib.luaL_loadstring(L, to_luastring(s));
  let msg = '';
  if (rc !== lua.LUA_OK) { msg = safeToJsString(L, -1, '?'); lua.lua_pop(L, 1); }
  console.log(`${tag}: ${rc === lua.LUA_OK ? 'PARSES' : 'FAIL ' + msg.slice(0, 110)}`);
  return rc === lua.LUA_OK;
}

console.log(`== ${file} (${src.length}B)`);
console.log('hasCompound:', shim.hasLuauCompoundAssign(src), 'hasLiterals:', shim.hasLuauOnlyLiterals(src), 'invalidEscapes:', shim.hasInvalidEscapes(src));
const t = shim.transformLuauToLua(src);
const r = shim.repairInvalidEscapes(src);
parses(src, 'original');
parses(t, 'transformed');
if (r.changed) parses(r.code, 'repaired');

// locate the first parse-fail offset in the ORIGINAL: binary-search by truncation
function firstFailOffset(s) {
  // parse successively larger prefixes; the first size where error changes → near the culprit
  let lo = 0, hi = s.length;
  // find smallest failing prefix
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const rc = lauxlib.luaL_loadstring(L, to_luastring(s.slice(0, mid)));
    if (rc !== lua.LUA_OK) { lua.lua_pop(L, 1); hi = mid; } else { lua.lua_pop(L, 1); lo = mid + 1; }
  }
  return lo;
}
if (!parses(src, 'recheck-original')) {
  const off = firstFailOffset(src);
  console.log('first fail ~offset', off, 'of', src.length);
  console.log('context:', JSON.stringify(src.slice(Math.max(0, off - 150), off + 150)));
}
