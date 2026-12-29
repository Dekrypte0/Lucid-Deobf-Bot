/**
 * Native Lua 5.3 jail (v2.31-era "64-bit Lua 5.3 jail").
 *
 * fengari is 32-bit lua_Integer — loop-based bit32 shims wrap at 2^31 and
 * 64-bit-keyed builds decrypt to garbage under it. This jail runs the REAL
 * Lua 5.3 (vendored binary, 64-bit lua_Integer) with a prelude that:
 *   · shapes a production-like Roblox environment (Is* probes green),
 *   · wraps load/loadstring/require/dofile — every captured chunk is
 *     serialized to the result JSON (chunk name + source prefix + size),
 *   · wraps print — captured lines,
 *   · never executes the payload outside the jail process (single native
 *     interpreter, hard wall-clock cap via spawn timeout).
 *
 * Result contract (mirrors harvest.js): { ok, ran, strings[], chunks[],
 * log[], runError?, error? } — chunks are { name, size, prefix }.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnHardened } from './security.js';
import { logger } from './logger.js';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LUA53 = path.join(HERE, '..', 'vendor', 'runtimes', 'lua5.3', 'lua');

export function hasLua53() {
  try { return fs.existsSync(LUA53) && fs.statSync(LUA53).size > 1000; } catch { return false; }
}

const PRELUDE = String.raw`
-- BX native 5.3 jail prelude
local __chunks, __strings, __log = {}, {}, {}
local __ran = false
local __maxStrings, __maxChunks = 4000, 200

local function snap(s)
  if type(s) ~= "string" then return nil end
  if #s > 2000000 then s = s:sub(1, 2000000) end
  return s
end

local function recordChunk(name, src)
  if #src == 0 then return end
  if #__chunks >= __maxChunks then return end
  __chunks[#__chunks + 1] = {
    name = tostring(name or ("chunk" .. #__chunks)),
    size = #src,
    prefix = snap(src:sub(1, 512)),
  }
end

-- Roblox-shaped environment (the probes the VM families run at init)
local __env = {
  _VERSION = "Lua 5.3",
  _G = nil,
  tostring = tostring, tonumber = tonumber, ipairs = ipairs, pairs = pairs,
  next = next, select = select, unpack = unpack or table.unpack,
  rawget = rawget, rawset = rawset, rawequal = rawequal, rawlen = rawlen,
  setmetatable = setmetatable, getmetatable = getmetatable,
  assert = assert, error = error, pcall = pcall, xpcall = xpcall,
  type = type, typeof = nil,
  print = function(...) local t = {} for i = 1, select("#", ...) do t[#t+1] = tostring(select(i, ...)) end
    __log[#__log + 1] = table.concat(t, " ") end,
  string = string, table = table, math = math, os = { time = os.time, clock = os.clock, date = function() return "" end },
  bit32 = bit32,
  utf8 = utf8,
  coroutine = coroutine,
  game = nil, workspace = nil, Instance = nil, task = nil, wait = nil,
  getgenv = function() return __env end,
  getfenv = function(f) return __env end,
  setfenv = function() return nil end,
  debug = { getinfo = function() return nil end, sethook = function() end, traceback = debug and debug.traceback or nil },
}
__env._G = __env
__env._ENV = __env
__env.typeof = function(v) return type(v) == "userdata" and "Instance" or type(v) end

-- load()/loadstring() interception: chunks land in the report
local function jailedLoad(ld, name, mode, env)
  local src
  if type(ld) == "function" then
    local parts = {}
    while true do local p = ld() if not p then break end parts[#parts+1] = p end
    src = table.concat(parts)
  else
    src = tostring(ld)
  end
  recordChunk(name, src)
  local f, err = load(src, name, "t", env or __env)
  return f, err
end

__env.load = jailedLoad
__env.loadstring = jailedLoad
__env.require = function(mod) __log[#__log + 1] = "require:" .. tostring(mod); return nil end
__env.dofile = function(p) recordChunk(p, tostring(p)); return nil end
__env.collectgarbage = function() return 0 end

-- run the target under the jail: compile the file, then load it INTO the
-- shaped env (Lua 5.3 has no loadstring — the prelude provides it via the
-- interceptor below; the file's globals are __env, not _G).
local target = arg and arg[1] or select(1, ...)
local fsrc, err0 = nil, nil
do
  local fh = io.open(target, "rb")
  if fh then fsrc = fh:read("*a") fh:close() end
end
if not fsrc then
  io.write('{"ok":false,"error":"cannot read input"}\n')
  return
end
local f, err = load(fsrc, "@" .. target, "t", __env)
if not f then
  io.write(string.format('{"ok":false,"error":"loadfile failed: %s"}\\n', (tostring(err):gsub('\\', '\\\\'):gsub('"', '\\"'))))
  return
end
__ran = true
local ok, rerr = pcall(f)
-- dump the report as one JSON line
local function jstr(s) return string.format('"%s"', tostring(s):gsub('\\', '\\\\\\\\'):gsub('"', '\\"'):gsub('\n', '\\n'):gsub('\r', '\\r'):gsub('[%z\1-\31]', function(c) return string.format('\\u%04x', c:byte()) end)) end
local out = {'{"ok":true,"ran":' .. tostring(__ran) .. ',"chunks":['}
for i, c in ipairs(__chunks) do
  out[#out+1] = (i > 1 and ',' or '') .. '{"name":' .. jstr(c.name) .. ',"size":' .. tostring(c.size) .. ',"prefix":' .. jstr(c.prefix) .. '}'
end
out[#out+1] = '],"strings":['
-- string capture: referenced chunk prefixes + print lines are the honest floor
local seen = {}
for _, c in ipairs(__chunks) do if #seen < __maxStrings then seen[c.prefix] = true end end
for _, l in ipairs(__log) do if #seen < __maxStrings and #l > 2 then seen[l] = true end end
local n = 0
for s in pairs(seen) do n = n + 1; out[#out+1] = (n > 1 and ',' or '') .. jstr(s) end
out[#out+1] = '],"log":['
for i, l in ipairs(__log) do if i <= 200 then out[#out+1] = (i > 1 and ',' or '') .. jstr(l) end end
out[#out+1] = '],"runError":' .. (rerr ~= nil and jstr(rerr) or 'null') .. '}'
io.write(table.concat(out), "\n")
`;

const preludePath = path.join(HERE, '..', 'vendor', 'runtimes', 'lua53-jail.lua');

export async function runLua53Jailed(inputPath, { timeoutMs = 30_000 } = {}) {
  if (!hasLua53()) return { ok: false, error: 'native Lua 5.3 runtime not present' };
  try {
    fs.writeFileSync(preludePath, PRELUDE);
    const r = await spawnHardened(LUA53, [preludePath, inputPath], {
      timeoutMs: Math.max(5_000, timeoutMs),
      label: 'lua53-jail',
      maxBuffer: 64 * 1024 * 1024,
      env: { PATH: process.env.PATH || '/usr/bin:/bin' },
    });
    const line = String(r.stdout || '').trim().split('\n').filter((l) => l.startsWith('{')).pop();
    if (!line) return { ok: false, error: `lua53 jail exit ${r.code}${r.killed ? ' (wall)' : ''} — no report` };
    const data = JSON.parse(line);
    return { ...data, strings: data.strings || [], chunks: data.chunks || [], log: data.log || [] };
  } catch (e) {
    logger.warn({ err: String(e?.message || e).slice(0, 150) }, 'lua53-runner: jail failed');
    return { ok: false, error: String(e?.message || e).slice(0, 200) };
  }
}
