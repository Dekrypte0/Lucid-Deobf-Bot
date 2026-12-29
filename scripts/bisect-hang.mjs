/* Bisect probe: where does the MoonSec V3 sample hang — compile or run? */
import fengari from 'fengari';
import fs from 'node:fs';
import { safeToJsString } from '/home/z/my-project/download/bypassx-deobf-bot/src/fengari-safe.js';

const { lua, lauxlib, lualib, to_luastring } = fengari;
const sample = process.argv[2] || '/home/z/my-project/download/bypassx-deobf-bot/var/corpus/moonsec-v3__00be3b574bc00f0f.lua';
const code = fs.readFileSync(sample, 'utf8');
console.error('sample bytes:', code.length);

const L = lauxlib.luaL_newstate();
lualib.luaL_openlibs(L);

// phase A: prelude (minimal — no capture instrumentation, just compat)
console.error('phase A: compile prelude');
const t0 = Date.now();
{
  const prelude = `
os = { clock = function() return 0 end, time = function() return 1762500000 end }
getfenv = function() return _G end
setfenv = function(f) return f end
`;
  const rc = lauxlib.luaL_dostring(L, to_luastring(prelude));
  console.error('phase A done:', rc === lua.LUA_OK, ((Date.now() - t0) / 1000).toFixed(2) + 's');
}

// phase B: compile the sample (load, no execution) — hooks irrelevant here
console.error('phase B: compile sample');
const t1 = Date.now();
{
  const lsrc = `return load(${JSON.stringify(code.slice(0, 1e6))})`;
  const rc = lauxlib.luaL_dostring(L, to_luastring(lsrc));
  console.error('phase B done:', rc === lua.LUA_OK, ((Date.now() - t1) / 1000).toFixed(2) + 's');
}

// phase C: run it with a count hook + tiny budget
console.error('phase C: run sample');
const t2 = Date.now();
let budget = 20e6;
try {
  lua.lua_sethook(L, () => {
    budget -= 2.5e6;
    if (budget <= 0) lauxlib.luaL_error(L, to_luastring('bx: budget'));
  }, lua.LUA_MASKCOUNT, 2.5e6);
  const rc = lauxlib.luaL_dostring(L, to_luastring(`
    local chunk = load(${JSON.stringify(code.slice(0, 1e6))})
    if not chunk then error('compile failed') end
    local ok, err = pcall(chunk)
    print('RAN:', ok, err)
  `));
  console.error('phase C done:', rc === lua.LUA_OK, ((Date.now() - t2) / 1000).toFixed(2) + 's');
  if (rc !== lua.LUA_OK) console.error('C err:', safeToJsString(L, -1, 'e').slice(0, 200));
} catch (e) {
  console.error('phase C exception:', e.message);
}
console.error('PROBE END');
