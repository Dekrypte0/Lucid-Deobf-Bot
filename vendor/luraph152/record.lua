-- ts a file that came from discord.gg/tbjBPTRnp

local frames, serial, steps, size = {}, 0, 0, 0
local stepLimit, byteLimit = __STEP_LIMIT__, __BYTE_LIMIT__
local names, ids, nextId = {}, {}, 0
local byte, fmt, concat, kind, raw, choose = string.byte, string.format, table.concat, type, rawget, select
local each, equal = next, rawequal
local batch, buffered, stopped = {}, 0, nil
local function drain()
    if buffered > 0 then
        out(concat(batch, '\n'))
        batch, buffered = {}, 0
    end
end
local function stop(reason)
    stopped = reason
    drain()
    error(reason, 0)
end
local function emit(s)
    size = size + #s + 1
    if size > byteLimit then stop('trace byte limit: ' .. byteLimit) end
    if #s > 65536 then stop('trace record exceeds 65536 bytes') end
    batch[#batch+1] = s
    buffered = buffered + #s + 1
    if buffered >= 32768 then drain() end
end
local small = {}
for i=1,255 do small[i] = 'n:' .. i end
local function scalar(v)
    local t = kind(v)
    if t == 'string' then
        if #v > 4096 then return 'bytes:' .. #v end
        if not v:find('[^ -~\\]') then return 's:' .. v end
        return 's:' .. (v:gsub('[^ -~\\]', function(c) return fmt('\\x%02x', byte(c)) end))
    end
    if t == 'number' then return small[v] or 'n:' .. fmt('%.17g', v) end
    if t == 'boolean' then return v and 'b:true' or 'b:false' end
    if t == 'nil' then return 'nil' end
    if scalarExtra then
        local value = scalarExtra(v)
        if value then return value end
    end
    if names[v] then return names[v] end
    if not ids[v] then nextId = nextId + 1 ids[v] = nextId end
    return t .. '#' .. ids[v]
end
-- A definition describes the exact operand reads of one dispatch. A D row
-- references it and records only register changes since this frame's last row.
local definitions, defCount = {}, 0
local pending, instruction, changes
local currentFrame
local function flushStep()
    if not pending then return end
    local key = concat(instruction, '\t')
    local id = definitions[key]
    if not id then
        defCount = defCount + 1
        if defCount > 200000 then stop('trace instruction dictionary limit: 200000') end
        id = defCount
        definitions[key] = id
        emit('DEF\t' .. id .. '\t' .. key)
    end
    changes[3] = id
    emit(concat(changes, '\t'))
    pending = nil
end
local function finishTrace()
    if stopped then return stopped end
    flushStep()
    drain()
end
local function values(label, ...)
    flushStep()
    local list = {label, tostring(choose('#', ...))}
    for i = 1, choose('#', ...) do list[#list + 1] = scalar(choose(i, ...)) end
    emit(concat(list, '\t'))
end
env.print = bridge(function(...) values('CALL', ...) end, 'print')
for _, key in ipairs({'print','ipairs','pairs','next','pcall','error','setmetatable','type','tonumber','tostring','select','unpack','assert','rawget','rawset','string','table','math','coroutine','bit','bit32','utf8'}) do
    local lib = env[key]
    if lib then
        names[lib] = 'global:' .. key
        if kind(lib) == 'table' then
            for k,v in pairs(lib) do
                if kind(v) == 'function' and kind(k) == 'string' then names[v] = 'global:' .. key .. '.' .. k end
            end
        end
    end
end
env.__frame152 = function(registers, fn, ...)
    serial = serial + 1
    frames[registers] = {id=serial}
    values('ENTER\t' .. serial, ...)
    emit('FUNCTION\t' .. serial .. '\t' .. scalar(fn))
end
local function capture(index, mode, slot)
    flushStep()
    emit('CAPTURE\t' .. index .. '\t' .. mode .. '\t' .. slot)
end
env.__capture152 = capture
env.__read152 = function(registers, name, value)
    local frame = frames[registers]
    if pending == frame then
        instruction[#instruction+1] = name .. '=' .. scalar(value)
    else
        flushStep()
        emit('READ\t' .. frame.id .. '\t' .. name .. '\t' .. scalar(value))
    end
    return value
end
env.__step152 = function(loop, pc, op, registers)
    flushStep()
    steps = steps + 1
    if steps > stepLimit then stop('VM step limit: ' .. stepLimit) end
    local frame = frames[registers]
    currentFrame = frame
    frame.location = loop .. ':' .. pc .. ':' .. op
    if steps <= 12000 and size < 4 * 1024 * 1024 then
        local row = {'STEP', frame.id, loop, pc, op}
        for i = 0, 255 do
            local x = raw(registers, i)
            if x ~= nil then row[#row+1] = i .. '=' .. scalar(x) end
        end
        emit(concat(row, '\t'))
        return
    end
    pending = frame
    instruction = {loop, pc, op}
    changes = {'D', frame.id, 0}
    local prev = frame.prev
    if not prev then prev = {} frame.prev = prev frame.count = 0 end
    local count, old = 0, frame.count
    for i,x in each,registers do
        if kind(i) == 'number' and i >= 0 and i <= 255 and i % 1 == 0 then
            count = count + 1
            local y = prev[i]
            if not equal(x,y) or (x == 0 and 1/x ~= 1/y) then
                if y == nil then old = old + 1 end
                changes[#changes+1] = i .. '=' .. scalar(x)
                prev[i] = x
            end
        end
    end
    if count < old then
        for i in each,prev do
            if raw(registers,i) == nil then
                changes[#changes+1] = i .. '=nil'
                prev[i] = nil
            end
        end
    end
    frame.count = count
end
