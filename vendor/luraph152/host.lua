local source, loader, modified = ...
local log = {}
local function out(line) log[#log+1] = line end
local function bridge(fn) return fn end
local env = {}
for name in ('_VERSION assert bit coroutine error getmetatable ipairs math next pairs pcall rawequal rawget rawlen rawset select setmetatable string table tonumber tostring type unpack xpcall getfenv setfenv'):gmatch('%S+') do
    env[name] = _G[name]
end
env._G = env
env.debug = {getinfo = debug.getinfo, traceback = debug.traceback}
local lua51 = setfenv ~= nil
local compile51, compile54 = loadstring, load
local function compile(text, name)
    if type(text) ~= 'string' or text:byte(1) == 27 or #text > 16777216 then error('invalid text chunk', 0) end
    if lua51 then
        local f, why = compile51(text, name)
        if not f then return nil, why end
        return setfenv(f, env)
    end
    return compile54(text, name, 't', env)
end
local function inner(text, name)
    if loader and text == loader then
        out('LOADER\t' .. #text)
        text = modified or loader
        env.loadstring = compile51
    end
    return compile(text, name)
end
env.loadstring = loader and inner or compile51
for _, name in ipairs({'python','jit','io','os','package','require','module','dofile','loadfile','ffi','debug','load','loadstring','loadlib'}) do
    _G[name] = nil
end
-- OBSERVE
local chunk = assert(compile(source, '=sample'))
values('RESULT', chunk())
local failure = finishTrace()
if failure then error(failure, 0) end
return log
