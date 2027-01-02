-- ts a file that came from discord.gg/tbjBPTRnp
-- Decode every reachable VM path after the observed application has finished.
-- The generated walkers retain VM decoding but omit guest calls and mutations.
local prototypes, prototypeIds, prototypeSites = {}, {}, {}
local active
local unknown, nilValue = {}, {}
local unpackValues = table.unpack or unpack
local buffers = buffer or env.buffer
local shared = {[env]=true,[_G]=true}
for _,name in ipairs({'string','table','math','coroutine','bit','bit32','buffer','debug','utf8'}) do
    if env[name] then shared[env[name]] = true end
end
local function snapshot(root)
    local saved = {}
    local function visit(value)
        if saved[value] or shared[value] or value == unknown or value == nilValue then return end
        if type(value)=='buffer' and buffers then
            local size = buffers.len(value)
            local copy = buffers.create(size)
            buffers.copy(copy,0,value,0,size)
            saved[value] = copy
        elseif type(value)=='table' then
            local copy = {}
            saved[value] = copy
            for key,item in next,value do
                copy[key] = item
                visit(key)
                visit(item)
            end
        end
    end
    visit(root)
    return saved
end
local function restore(saved)
    for original,copy in next,saved do
        if type(original)=='buffer' then
            buffers.copy(original,0,copy,0,buffers.len(copy))
        else
            for key,item in next,original do
                if copy[key] == nil then rawset(original,key,nil) end
            end
            for key,item in next,copy do
                if not rawequal(rawget(original,key),item) then rawset(original,key,item) end
            end
        end
    end
end
local function record(line)
    active.bytes = active.bytes + #line + 1
    if active.bytes > byteLimit then error('decode byte limit', 0) end
    active.events[#active.events+1] = line
end
local tableValue, functionValue = {}, {}
env.__unknown152, env.__nil152 = unknown, nilValue
env.__table152, env.__function152 = tableValue, functionValue
env.__registers152 = function() return setmetatable({}, {__index=function() return unknown end}) end
env.__invalidate152 = function(registers, base, count)
    if count < 0 or count > 4096 then error('invalid decode register range', 0) end
    for slot=base,base+count-1 do
        active.define(slot)
        registers[slot] = unknown
    end
end
local operators = {
    ['+']=function(a,b) return a+b end, ['-']=function(a,b) return a-b end,
    ['*']=function(a,b) return a*b end, ['/']=function(a,b) return a/b end,
    ['//']=function(a,b) return math.floor(a/b) end,
    ['%']=function(a,b) return a%b end, ['^']=function(a,b) return a^b end,
    ['..']=function(a,b) return a..b end, ['<']=function(a,b) return a<b end,
    ['<=']=function(a,b) return a<=b end, ['>']=function(a,b) return a>b end,
    ['>=']=function(a,b) return a>=b end, ['==']=function(a,b) return a==b end,
    ['~=']=function(a,b) return a~=b end,
}
local bitFunctions = {}
for _,library in ipairs({env.bit or {},env.bit32 or {}}) do
    for name,fn in pairs(library) do
        if type(fn)=='function' then bitFunctions[fn] = true end
    end
end
env.__bit152 = function(fn,a,b)
    if not bitFunctions[fn] or type(a)~='number' or type(b)~='number' then return unknown end
    local ok,value = pcall(fn,a,b)
    return ok and value or unknown
end
env.__lookup152 = function(t, k)
    local value = type(t) == "table" and t[k] or nil
    if value == nil then return nilValue end
    return value
end
env.__field152 = function(t, k)
    local kind = type(t)
    if kind ~= "table" and kind ~= "string" and kind ~= "userdata" then return unknown end
    if k == nilValue or k == unknown then return unknown end
    local ok, value = pcall(function() return t[k] end)
    if not ok then return unknown end
    if value == nil then return nilValue end
    return value
end
env.__cell152 = function(t, k)
    local cell = type(t) == "table" and t[k] or nil
    if type(cell) ~= "table" then return unknown end
    local owner, slot = cell[4], cell[6]
    if type(owner) ~= "table" then return unknown end
    local ok, value = pcall(function() return owner[slot] end)
    if not ok then return unknown end
    if value == nil then return nilValue end
    return value
end
env.__setcell152 = function(t, k, v)
    local cell = type(t) == "table" and t[k] or nil
    if type(cell) ~= "table" then return unknown end
    local owner, slot = cell[4], cell[6]
    if type(owner) ~= "table" then return unknown end
    pcall(function() owner[slot] = v == nilValue and nil or v end)
    return unknown
end
env.__uint32152 = function(value)
    if type(value) ~= 'number' then return unknown end
    local reduced = value % 4294967296
    return reduced == reduced and reduced-reduced%1 or 0
end
env.__cmpreg152 = function(registers, slot, operator, value)
    if type(slot) ~= 'number' or type(value) == 'table' and (value == unknown or value.__cmp152) then return unknown end
    local left = registers[slot]
    if type(left) == 'table' and left.__cmp152 then left = unknown end
    if left ~= unknown then
        if operator == '==' then return left == value end
        return left ~= value
    end
    return {__cmp152=true, registers=registers, slot=slot, value=value, onTrue=(operator == '==')}
end
env.__abstract152 = function(operator, a, b)
    if operator == '' then return a end
    if type(a) == 'table' and a.__cmp152 then
        if operator == 'not' and b == nil then
            return {__cmp152=true, registers=a.registers, slot=a.slot, value=a.value, onTrue=not a.onTrue}
        end
        return unknown
    end
    if type(b) == 'table' and b.__cmp152 then return unknown end
    if a == unknown or b == unknown then return unknown end
    if operator == 'not' then return a == nilValue or not a end
    if a == nilValue then a = nil end
    if b == nilValue then b = nil end
    if operator == '#' then return type(a)=='string' and #a or unknown end
    if operator == '-' and b == nil then return type(a)=='number' and -a or unknown end
    if operator == '==' then return a == b end
    if operator == '~=' then return a ~= b end
    if (type(a)=='table' or type(a)=='function' or type(a)=='userdata') or
       (type(b)=='table' or type(b)=='function' or type(b)=='userdata') then return unknown end
    local fn = operators[operator]
    if not fn then return unknown end
    local ok, value = pcall(fn,a,b)
    if ok then return value == nil and nilValue or value end
    return unknown
end
env.__prototype152 = function(identity, runner, arguments)
    local site
    if active then
        site = active.id .. '/' .. active.current:match('^([^:]+:[^:]+:[^:]+)')
    elseif currentFrame and currentFrame.proto then
        site = currentFrame.proto .. '/' .. currentFrame.location
    else
        site = 'root'
    end
    local id = prototypeSites[site] or prototypeIds[identity]
    if not id then
        id = #prototypes + 1
        if id > 2048 then stop('prototype limit: 2048') end
        prototypeIds[identity] = id
        prototypes[id] = {run=runner, arguments=arguments, saved=snapshot(arguments)}
    end
    prototypeSites[site], prototypeIds[identity] = id,id
    if active then record('RCHILD\t' .. active.id .. '\t' .. active.current .. '\t' .. id) end
    return id
end
env.__link152 = function(registers, proto)
    flushStep()
    frames[registers].proto = proto
    emit('RFRAME\t' .. frames[registers].id .. '\t' .. proto)
end
env.__capture152 = function(index, mode, slot)
    if active then
        record('RCAPTURE\t' .. active.id .. '\t' .. active.current .. '\t' .. index .. '\t' .. mode .. '\t' .. slot)
    else
        capture(index, mode, slot)
    end
end
local function edge(target)
    if active.current then
        record('REDGE\t' .. active.id .. '\t' .. active.current .. '\t' .. (active.outcome or '-') .. '\t' .. target)
    end
end
env.__visit152 = function(loop, pc, opcode, registers)
    local point = loop .. ':' .. pc .. ':' .. opcode
    if active.point then active.model.edges[active.point][point] = true end
    active.point, active.definitionIndex = point,0
    if not active.model.edges[point] then active.model.edges[point] = {} end
    local values = {}
    for _,iteration in ipairs(active.iterations) do
        if iteration.known then
            values[#values+1] = iteration.site .. '=' .. scalar(iteration.cursor)
        end
    end
    for _,slot in ipairs(active.model.order[point] or {}) do
        values[#values+1] = slot .. '=' .. scalar(registers[slot])
    end
    local previousPoint = active.current and active.current:match('^([^:]+:[^:]+:[^:]+)') or '-'
    values[#values+1] = 'p=' .. previousPoint
    local signature = concat(values, '|')
    local context = active.contexts[signature]
    if not context then context = active.nextContext active.nextContext = context + 1 active.contexts[signature] = context end
    local key = loop .. ':' .. pc .. ':' .. opcode .. ':' .. context
    edge(key)
    if not active.current then record('RENTRY\t' .. active.id .. '\t' .. key) end
    active.current, active.outcome = key, nil
    active.steps = active.steps + 1
    if active.steps > 200000 then error('decode step limit: 200000', 0) end
    local prior, changed = active.states[key], false
    if not prior then
        prior = {}
        for slot,value in pairs(registers) do prior[slot] = value end
        active.states[key], changed = prior, true
    else
        for slot,value in pairs(prior) do
            if registers[slot] ~= value and value ~= unknown then
                prior[slot], changed = unknown, true
            end
        end
        for slot,value in pairs(registers) do
            if prior[slot] == nil then prior[slot], changed = unknown, true end
        end
        for slot,value in pairs(prior) do registers[slot] = value end
    end
    if not changed and #active.history >= #active.forced then return false end
    record('RSTEP\t' .. active.id .. '\t' .. key)
    return true
end
env.__instruction152 = function(fields, helpers, ...)
    for index, name in ipairs(fields) do
        local value = choose(index,...)
        if type(value)=='string' and #value>4096 and #value<=8388608 then
            local hex = {}
            for pos=1,#value do hex[pos] = string.format('%02x',string.byte(value,pos)) end
            hex = table.concat(hex)
            local width, count = 32768, math.ceil(#hex/32768)
            for part=1,count do
                record('RREADPART\t' .. active.id .. '\t' .. active.current .. '\t' .. name .. '\t' ..
                       part .. '\t' .. count .. '\t' .. hex:sub((part-1)*width+1,part*width))
            end
        else
            record('RREAD\t' .. active.id .. '\t' .. active.current .. '\t' .. name .. '\t' .. scalar(value))
        end
    end
    if helpers then
        for name, fn in pairs(helpers) do
            record('RBIT\t' .. name .. '\t' .. scalar(fn))
        end
    end
end
local function branch(value)
    if type(value) == 'table' and value.__cmp152 then
        local selected = branch(unknown)
        if selected == value.onTrue then
            local target = value.value
            value.registers[value.slot] = target == nilValue and nilValue or target
        end
        return selected
    end
    if value ~= unknown then
        local selected = value ~= nilValue and not not value
        active.outcome = selected and 'true' or 'false'
        record('RCONST\t' .. active.id .. '\t' .. active.current .. '\t' .. active.outcome)
        return selected
    end
    local pos = #active.history + 1
    local selected = active.forced[pos] == true
    local choices = active.branches[active.current]
    if not choices then choices = {} active.branches[active.current] = choices end
    local opposite = not selected
    if not choices[opposite] then
        local path = {}
        for i, value in ipairs(active.history) do path[i] = value end
        path[pos] = opposite
        active.queue[#active.queue+1] = path
        choices[opposite] = true
    end
    choices[selected] = true
    active.history[pos] = selected
    active.outcome = selected and 'true' or 'false'
    return selected
end
env.__branch152 = branch
env.__for152 = function(registers, base, numeric)
    local iteration = {site=active.point,base=base,numeric=numeric}
    if numeric then
        local first,limit,step = registers[base],registers[base+1],registers[base+2]
        if type(first)=='number' and type(limit)=='number' and type(step)=='number' and
           step~=0 and first==first and limit==limit and step==step and
           math.abs((limit-first)/step)<=4096 then
            iteration.known,iteration.cursor,iteration.limit,iteration.step = true,first-step,limit,step
        end
    end
    active.iterations[#active.iterations+1] = iteration
end
env.__next152 = function(registers, base, count, numeric)
    local iteration = active.iterations[#active.iterations]
    if not iteration or iteration.numeric~=numeric then error('inconsistent decode iteration',0) end
    local value,selected = unknown
    if iteration.known then
        value = iteration.cursor+iteration.step
        selected = iteration.step>0 and value<=iteration.limit or iteration.step<0 and value>=iteration.limit
        iteration.cursor = value
    else
        selected = branch(unknown)
    end
    if iteration.known then
        active.outcome = selected and 'true' or 'false'
    end
    if selected then
        for slot=base,base+count-1 do
            active.define(slot)
            registers[slot] = numeric and value or unknown
        end
    else
        active.iterations[#active.iterations] = nil
    end
    return selected
end
env.__end152 = function()
    edge('end')
    active.current = nil
end
local function depends(destination, ...)
    local definitions = active.model.definitions[active.point]
    if not definitions then definitions = {} active.model.definitions[active.point] = definitions end
    active.definitionIndex = active.definitionIndex + 1
    local deps = {...}
    local prior = definitions[active.definitionIndex]
    if prior then
        if prior.slot ~= destination or #prior.deps ~= #deps then error('inconsistent decode dependencies',0) end
        for index,slot in ipairs(deps) do
            if prior.deps[index] ~= slot then error('inconsistent decode dependencies',0) end
        end
    else
        definitions[active.definitionIndex] = {slot=destination,deps=deps}
    end
end
env.__depends152 = depends
env.__jump152 = function(registers, slot)
    local seeds = active.model.seeds[active.point]
    if not seeds then seeds = {} active.model.seeds[active.point] = seeds end
    seeds[slot] = true
    local target = registers[slot]
    if type(target) ~= 'number' then
        error('unresolved indirect VM jump', 0)
    end
    return target
end
env.__unsupported152 = function(reason) error(reason, 0) end
local function partition(model)
    local live,parents,queue,pending = {},{},{},{}
    for point,edges in pairs(model.edges) do
        live[point] = {}
        queue[#queue+1],pending[point] = point,true
        for target in pairs(edges) do
            parents[target] = parents[target] or {}
            parents[target][point] = true
        end
    end
    local cursor = 1
    while cursor <= #queue do
        local point = queue[cursor]
        cursor,pending[point] = cursor+1,nil
        local before = {}
        for target in pairs(model.edges[point]) do
            for slot in pairs(live[target]) do before[slot] = true end
        end
        local definitions = model.definitions[point] or {}
        for index=#definitions,1,-1 do
            local definition = definitions[index]
            if before[definition.slot] then
                before[definition.slot] = nil
                for _,slot in ipairs(definition.deps) do before[slot] = true end
            end
        end
        for slot in pairs(model.seeds[point] or {}) do before[slot] = true end
        local changed = false
        for slot in pairs(before) do
            if not live[point][slot] then live[point][slot],changed = true,true end
        end
        if changed then
            for parent in pairs(parents[point] or {}) do
                if not pending[parent] then queue[#queue+1],pending[parent] = parent,true end
            end
        end
    end
    local changed = false
    for point,slots in pairs(live) do
        local order = {}
        for slot in pairs(slots) do order[#order+1] = slot end
        table.sort(order)
        local prior = model.order[point] or {}
        if concat(prior,',') ~= concat(order,',') then changed = true end
        model.order[point] = order
    end
    return changed
end
local originalFinish = finishTrace
finishTrace = function()
    local failure = originalFinish()
    if failure then return failure end
    local id = 1
    while id <= #prototypes do
        local model = {edges={},definitions={},seeds={},order={}}
        local retry = true
        while retry do
            active = {id=id, queue={{}}, states={}, branches={}, steps=0, model=model,
                      contexts={}, nextContext=1, events={}, bytes=0,define=depends}
            local cursor = 1
            while cursor <= #active.queue do
                if cursor > 8192 then record('RFAIL\t' .. id .. '\tdecode path limit: 8192') break end
                active.forced, active.history = active.queue[cursor], {}
                active.current, active.outcome, active.point = nil, nil, nil
                active.iterations = {}
                restore(prototypes[id].saved)
                local arguments = prototypes[id].arguments
                local ok, why = pcall(prototypes[id].run,unpackValues(arguments,1,arguments.n))
                if not ok then
                    record('RFAIL\t' .. id .. '\t' .. scalar(why))
                    break
                end
                cursor = cursor + 1
            end
            retry = partition(model)
            if not retry then for _,line in ipairs(active.events) do emit(line) end end
        end
        emit('RDONE\t' .. id)
        id = id + 1
    end
    active = nil
    emit('RCOMPLETE\t' .. #prototypes)
    drain()
end
