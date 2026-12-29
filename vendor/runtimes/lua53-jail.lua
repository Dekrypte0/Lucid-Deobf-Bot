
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
