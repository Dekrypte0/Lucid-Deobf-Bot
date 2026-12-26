// Sandboxed Lua 5.3 runner for differential checks (fengari = pure JS, no OS/IO).
// Exposes only base/string/table/math/coroutine; no io/os/require/loadfile/dofile.
'use strict';
// Sandboxed Lua 5.3 runner (fengari is pure JavaScript). Exposes base/string/table/math/coroutine only.
const { lua, lauxlib, lualib, to_luastring, to_jsstring } = require('fengari');

const BUDGET = Number(process.env.LUA_BUDGET || 5e6); // VM instructions
// Lua 5.1-era shims so 5.1/Luau samples run on fengari (Lua 5.3). Pure Lua, no host access.
const PRELUDE = `
bit32 = {}
local M = 0xFFFFFFFF
local function fold(f, init) return function(...) local r = init for _, v in ipairs({...}) do r = f(r, v & M) end return r & M end end
bit32.band = fold(function(a, b) return a & b end, M)
bit32.bor = fold(function(a, b) return a | b end, 0)
bit32.bxor = fold(function(a, b) return a ~ b end, 0)
bit32.bnot = function(x) return (~x) & M end
bit32.lshift = function(x, n) return ((x & M) << n) & M end
bit32.rshift = function(x, n) return (x & M) >> n end
bit32.arshift = function(x, n) return ((x & M) >> n) end
os = { clock = function() return 0 end, time = function() return 0 end }
getfenv = function() return _G end
setfenv = function(f) return f end
`;
function runSource(src) {
  const L = lauxlib.luaL_newstate();
  const out = [];
  lauxlib.luaL_requiref(L, to_luastring('_G'), lualib.luaopen_base, 1); lua.lua_pop(L, 1);
  lauxlib.luaL_requiref(L, to_luastring('string'), lualib.luaopen_string, 1); lua.lua_pop(L, 1);
  lauxlib.luaL_requiref(L, to_luastring('table'), lualib.luaopen_table, 1); lua.lua_pop(L, 1);
  lauxlib.luaL_requiref(L, to_luastring('math'), lualib.luaopen_math, 1); lua.lua_pop(L, 1);
  lauxlib.luaL_requiref(L, to_luastring('coroutine'), lualib.luaopen_coroutine, 1); lua.lua_pop(L, 1);
  for (const g of ['dofile', 'loadfile', 'require']) {
    lua.lua_pushnil(L); lua.lua_setglobal(L, to_luastring(g));
  }
  lua.lua_pushjsfunction(L, (S) => {
    const n = lua.lua_gettop(S); const parts = [];
    for (let i = 1; i <= n; i++) {
      lauxlib.luaL_tolstring(S, i);
      parts.push(to_jsstring(lua.lua_tostring(S, -1)));
      lua.lua_pop(S, 1);
    }
    out.push(parts.join('\t'));
    return 0;
  });
  lua.lua_setglobal(L, to_luastring('print'));
  lua.lua_sethook(L, () => {
    lauxlib.luaL_error(L, to_luastring('instruction budget exceeded'));
  }, lua.LUA_MASKCOUNT, BUDGET);
  let status = lauxlib.luaL_loadstring(L, to_luastring(PRELUDE));
  if (status === lua.LUA_OK) status = lua.lua_pcall(L, 0, 0, 0);
  if (status === lua.LUA_OK) status = lauxlib.luaL_loadstring(L, to_luastring(src));
  let error = null;
  if (status === lua.LUA_OK) {
    status = lua.lua_pcall(L, 0, 0, 0);
  }
  if (status !== lua.LUA_OK) error = to_jsstring(lua.lua_tostring(L, -1) || to_luastring('?'));
  return { ok: status === lua.LUA_OK, error, output: out };
}

module.exports = { runSource, PRELUDE };
