/* Bisect probe 2: minimal prelude vs REAL jail-prelude.PRELUDE */
import fengari from 'fengari';
import fs from 'node:fs';
import { PRELUDE } from '../src/jail-prelude.js';

const { lua, lauxlib, lualib, to_luastring } = fengari;
const sample = process.argv[2] || '/home/z/my-project/download/bypassx-deobf-bot/var/corpus/moonsec-v3__00be3b574bc00f0f.lua';
const code = fs.readFileSync(sample, 'utf8');

const L = lauxlib.luaL_newstate();
lualib.luaL_openlibs(L);

console.error('phase A: REAL prelude');
let t0 = Date.now();
{
  let rc = lauxlib.luaL_dostring(L, to_luastring(PRELUDE));
  console.error('phase A done:', rc === lua.LUA_OK, ((Date.now() - t0) / 1000).toFixed(2) + 's');
  if (rc !== lua.LUA_OK) { console.error('prelude err:', safeStr(L)); process.exit(1); }
}

console.error('phase C: run sample with REAL prelude + tiny budget');
t0 = Date.now();
let budget = 20e6;
try {
  lua.lua_sethook(L, () => {
    budget -= 2.5e6;
    if (budget <= 0) lauxlib.luaL_error(L, to_luastring('bx: budget'));
  }, lua.LUA_MASKCOUNT, 2.5e6);
  const rc = lauxlib.luaL_dostring(L, to_luastring(`
    _BX_LOG = _BX_LOG or {}
    local chunk = load(${JSON.stringify(code.slice(0, 1e6))})
    if not chunk then error('compile failed') end
    local ok, err = pcall(chunk)
    _BX_LOG[#_BX_LOG + 1] = 'RAN: ' .. tostring(ok) .. ' ' .. tostring(err)
  `));
  console.error('phase C done:', rc === lua.LUA_OK, ((Date.now() - t0) / 1000).toFixed(2) + 's');
} catch (e) {
  console.error('phase C exception (JS):', e.message.slice(0, 200));
}
console.error('PROBE END');

function safeStr(L2) {
  try { return fengari.to_jsstring(lua.lua_tostring(L2, -1)); } catch { return '?'; }
}
