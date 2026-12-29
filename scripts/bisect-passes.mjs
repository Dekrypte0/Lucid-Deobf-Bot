/**
 * Bisect which transform pass corrupts a fixture.
 * Usage: node scripts/bisect-passes.mjs <fixture>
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

function parses(s, tag) {
  const rc = lauxlib.luaL_loadstring(L, to_luastring(s));
  let msg = '';
  if (rc !== lua.LUA_OK) { msg = safeToJsString(L, -1, '?'); lua.lua_pop(L, 1); }
  console.log(`${tag.padEnd(28)} ${rc === lua.LUA_OK ? 'PARSES' : 'FAIL ' + msg.slice(0, 90)}`);
  return rc === lua.LUA_OK;
}
const L = lauxlib.luaL_newstate();

// step 1: if-expr edits only (replicating transformLuauToLua pass 1)
const { ifEdits, compoundEdits } = shim.collectLuauEdits(src);
console.log('ifEdits:', ifEdits.length, 'compoundEdits:', compoundEdits.length);
let out1 = src;
{
  ifEdits.sort((a, b) => b.start - a.start);
  let lastStart = Infinity;
  for (const e of ifEdits) {
    if (e.end > lastStart) continue;
    lastStart = e.start;
    out1 = out1.slice(0, e.start) + e.replacement + out1.slice(e.end);
  }
}
parses(out1, 'after if-expr pass');
console.log('if-expr sample:', JSON.stringify(ifEdits[0] ? src.slice(ifEdits[0].start, Math.min(ifEdits[0].end, ifEdits[0].start + 90)) : '(none)'));

// step 2: + compound edits
let out2 = out1;
{
  compoundEdits.sort((a, b) => b.start - a.start);
  let lastStart = Infinity;
  for (const e of compoundEdits) {
    if (e.end > lastStart) continue;
    lastStart = e.start;
    out2 = out2.slice(0, e.start) + e.replacement + out2.slice(e.end);
  }
}
parses(out2, 'after compound pass');

// step 3: full transform
const t = shim.transformLuauToLua(src);
parses(t, 'full transform');
