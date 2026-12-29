/**
 * Test the Luau literal normalizer:
 *   1. unit semantics — continue→goto behaves like Luau continue (run in fengari)
 *   2. the real Tokra v14.4.2 sample parses after the transform
 */
import fengari from 'fengari';
import { transformLuauToLua, normalizeLuauLiterals, hasLuauCompoundAssign } from '../src/luau-shim.js';
import { verifyCode } from '../src/validate.js';
import fs from 'node:fs/promises';

const { lua, lauxlib, lualib, to_luastring, to_jsstring } = fengari;

function runLua(code) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const status = lauxlib.luaL_dostring(L, to_luastring(code));
  const err = status !== lua.LUA_OK ? lua.lua_tojsstring(L, -1) : null;
  return { status, err, L };
}

// ---- 1. continue semantics ----------------------------------------------------
const cases = [
  // sum odds 1..10 skipping evens via continue (while loop)
  {
    name: 'while+continue',
    luau: `
local acc = {}
local i = 0
while i < 10 do
  i = i + 1
  if i % 2 == 0 then continue end
  acc[#acc+1] = i
end
return table.concat(acc, ",")`,
    want: '1,3,5,7,9',
  },
  {
    name: 'for+continue',
    luau: `
local acc = {}
for i = 1, 8 do
  if i % 2 == 0 then continue end
  acc[#acc+1] = i
end
return table.concat(acc, ",")`,
    want: '1,3,5,7',
  },
  {
    name: 'repeat+continue',
    luau: `
local acc = {}
local i = 0
repeat
  i = i + 1
  if i % 2 == 0 then continue end
  acc[#acc+1] = i
until i >= 8
return table.concat(acc, ",")`,
    want: '1,3,5,7',
  },
  {
    name: 'nested+locals-after-continue',
    luau: `
local acc = {}
for i = 1, 6 do
  if i == 2 then continue end
  local z = i * 10
  if z == 30 then continue end
  acc[#acc+1] = z
end
return table.concat(acc, ",")`,
    want: '10,40,50,60',
  },
  {
    name: 'identifier-continue-untouched',
    luau: `
local continue = 5
local t = { continue = 7 }
return continue + t.continue`,
    want: '12',
  },
];

let pass = 0;
for (const c of cases) {
  const luaCode = transformLuauToLua(c.luau);
  const wrapped = `local __f = function() ${luaCode} end; local ok, r = pcall(__f); ${c.want.startsWith('local') ? '' : ''}if not ok then return 'ERR:'..tostring(r) end; return r`;
  const res = runLua(`return (function() ${luaCode} end)()`);
  const got = res.err ? `ERR:${res.err}` : to_jsstring(lua.lua_tostring(res.L, -1) || to_luastring(''));
  const okRun = got === c.want;
  if (okRun) pass += 1;
  console.log(`${okRun ? 'PASS' : 'FAIL'} ${c.name}: got=${JSON.stringify(got)} want=${JSON.stringify(c.want)}`);
  if (!okRun && res.err) console.log('  err:', res.err);
}

// ---- 2. real sample ------------------------------------------------------------
const src = await fs.readFile('var/tokra-6961824067.luau', 'utf8');
const t0 = Date.now();
const lit = normalizeLuauLiterals(src);
const t1 = Date.now();
console.log(`\nnormalize: ${lit.numbers} numbers, ${lit.unicode} unicode, ${lit.continues} continues in ${t1 - t0}ms`);
const full = transformLuauToLua(src);
const t2 = Date.now();
console.log(`full transform: ${t2 - t1}ms, gate=${hasLuauCompoundAssign(src)}`);
const v1 = verifyCode(src, { lang: 'lua', filename: 'raw.lua' });
const v2 = verifyCode(full, { lang: 'lua', filename: 'transformed.lua' });
console.log(`verify raw:         ${v1.status} — ${v1.detail}`);
console.log(`verify transformed: ${v2.status} — ${v2.detail}`);
if (v2.status === 'verified') {
  await fs.writeFile('var/tokra-normalized.lua', full);
  console.log('written var/tokra-normalized.lua');
}
console.log(`\nsemantic cases: ${pass}/${cases.length} passed`);
