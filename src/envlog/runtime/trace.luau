






local function makeTrace(Types)
    local Trace = {}

    local REC = "\30"
    local LIMITS = { total = 20000, perKind = 4000 }
    local MAX_RECORD_BYTES = 65536
    local MAX_TRACE_BYTES = 2 * 1024 * 1024
    local MAX_EVENT_BYTES = 1024 * 1024
    local CHUNK_BYTES = 8192
    local captureId = 0
    local storedBytes, forcedRecords = 0, 0
    local oversized, recordDrops = 0, 0

    Trace.records = {}
    Trace.counts = {}
    Trace.limits = LIMITS

    
    Trace.sink = nil
    Trace.dropped = 0
    Trace.operations = { reads = 0, writes = 0, calls = 0, waits = 0, signals = 0,
        constructors = 0, unknownGlobals = 0, callbacks = 0, outputs = 0, errors = 0 }
    local callbackScopes = setmetatable({}, { __mode = "k" })
    local callbackRuns = {}
    local sequence, nextThread = 0, 0
    local pendingMissing, flushMissing
    local threadIds = setmetatable({}, { __mode = "k" })
    local clock = function() return 0 end
    function Trace.setClock(fn) clock = fn end
    function Trace.threadId(co)
        if not co then return nil end
        if not threadIds[co] then nextThread += 1; threadIds[co] = nextThread end
        return threadIds[co]
    end
    local OPERATION_KINDS = { prop = "reads", setprop = "writes", call = "calls",
        output = "outputs", error = "errors", wait = "waits", ["callback-run"] = "callbacks" }

    function Trace.operation(name)
        if Trace.sink then Trace.operations[name] = (Trace.operations[name] or 0) + 1 end
    end

    function Trace.configure(maxRecords)
        local n = tonumber(maxRecords)
        if n and n > 0 then LIMITS.total = math.min(20000, math.floor(n)) end
    end

    local function recordFits(value, budget, depth)
        if depth > 8 then return -1 end
        if type(value) == "string" then return budget - #value end
        if type(value) ~= "table" then return budget - 24 end
        local entries = 0
        for key, child in pairs(value) do
            entries += 1
            if entries > 512 then return -1 end
            budget = recordFits(key, budget, depth + 1)
            budget = recordFits(child, budget, depth + 1)
            if budget < 0 then return -1 end
        end
        return budget
    end

    local function store(kind, rec, bytes, force)
        if force then forcedRecords += 1 end
        storedBytes += bytes
        local bucket = Trace.counts[kind]
        if not bucket then
            bucket = { count = 0, samples = {}, dropped = 0 }
            Trace.counts[kind] = bucket
        end
        bucket.count = bucket.count + 1
        if #bucket.samples < 40 then
            table.insert(bucket.samples, rec)
        else
            bucket.dropped = bucket.dropped + 1
        end

        if force or #Trace.records < LIMITS.total then
            table.insert(Trace.records, rec)
            if Trace.sink then Trace.sink(rec) end
        else
            Trace.dropped = Trace.dropped + 1
            recordDrops += 1
        end
        return true
    end

    local function push(kind, rec, force)
        if pendingMissing and kind ~= "missing-repeat" then flushMissing(true) end
        sequence += 1
        rec.seq, rec.time = sequence, clock()
        local co = coroutine.running()
        if rec.thread == nil then rec.thread = Trace.threadId(co) end
        local operation = OPERATION_KINDS[kind]
        if operation then Trace.operation(operation) end
        if kind == "missing" and tostring(rec.what):sub(1, 7) == "global " then Trace.operation("unknownGlobals") end
        local scope = callbackScopes[coroutine.running()]
        if scope and rec.scope == nil and kind ~= "missing-repeat" then rec.scope = scope.capture end
        -- Count rejected events without serializing them after the frame budget is full.
        if not force and #Trace.records >= LIMITS.total then
            Trace.dropped += 1; recordDrops += 1; return false
        end
        if recordFits(rec, MAX_EVENT_BYTES, 0) < 0 then
            Trace.dropped += 1; oversized += 1; return false
        end
        local encoded = Trace.jsonEncode(rec)
        local bytes = #encoded
        if bytes > MAX_EVENT_BYTES or (force and (bytes > MAX_RECORD_BYTES or forcedRecords >= 32)) then
            Trace.dropped += 1; oversized += 1; return false
        end
        if bytes <= MAX_RECORD_BYTES then
            if not force and storedBytes + bytes > MAX_TRACE_BYTES then
                Trace.dropped += 1; oversized += 1; return false
            end
            return store(kind, rec, bytes, force)
        end
        local chunks = math.ceil(bytes / CHUNK_BYTES)
        if #Trace.records + chunks + 1 > LIMITS.total then Trace.dropped += 1; recordDrops += 1; return false end
        if storedBytes + bytes * 2 + (chunks + 1) * 160 > MAX_TRACE_BYTES then
            Trace.dropped += 1; oversized += 1; return false
        end
        captureId += 1
        local metadata = { kind = "trace-capture", id = captureId, bytes = bytes, chunks = chunks }
        store(metadata.kind, metadata, #Trace.jsonEncode(metadata), false)
        for index = 1, chunks do
            local fragment = encoded:sub((index - 1) * CHUNK_BYTES + 1, index * CHUNK_BYTES)
            local hex = fragment:gsub(".", function(c) return string.format("%02x", string.byte(c)) end)
            local frame = { kind = "trace-fragment", id = captureId, index = index, hex = hex }
            store(frame.kind, frame, #Trace.jsonEncode(frame), false)
        end
        return true
    end

    
    
    
    local JSON_NULL = {}
    local function preview(value, depth)
        depth = depth or 0
        local t = type(value)
        if t == "string" then
            if #value > 220 then return string.sub(value, 1, 220) .. "..." end
            return value
        end
        if t == "number" or t == "boolean" or t == "nil" then return value end
        if t == "function" then return "<function>" end
        if t == "vector" then return ("Vector3(%.4g, %.4g, %.4g)"):format(value.x, value.y, value.z) end
        if t == "table" then
            if depth > 1 then return "<table>" end
            local mt = getmetatable(value)
            local name = type(mt) == "table" and rawget(mt, "__type")
            
            
            if name and Types[name] == mt then
                if name == "Vector3" then
                    return ("Vector3(%.4g, %.4g, %.4g)"):format(value.X or 0, value.Y or 0, value.Z or 0)
                elseif name == "Vector2" then
                    return ("Vector2(%.4g, %.4g)"):format(value.X or 0, value.Y or 0)
                elseif name == "CFrame" then
                    local p = value.Position
                    return ("CFrame(%.4g, %.4g, %.4g)"):format(p and p.X or 0, p and p.Y or 0, p and p.Z or 0)
                elseif name == "Color3" then
                    return ("Color3(%.4g, %.4g, %.4g)"):format(value.R or 0, value.G or 0, value.B or 0)
                elseif name == "UDim2" then
                    return "UDim2(...)"
                elseif name == "EnumItem" then
                    return "Enum." .. tostring(value.EnumType) .. "." .. value.Name
                elseif name == "RaycastResult" then
                    return "<RaycastResult>"
                end
            end
            if rawget(value, "__class") then return "<Instance>" end
            return "<table>"
        end
        return "<" .. t .. ">"
    end

    Trace.preview = preview

    
    
    local function valueData(value)
        if type(value) == "vector" then return { type = "Vector3", components = { value.x, value.y, value.z } } end
        if Types.valueType(value) == "DateTime" then
            return { type = "DateTime", components = { value.UnixTimestampMillis } }
        end
        if type(value) ~= "table" then return nil end
        local mt = getmetatable(value)
        local name = type(mt) == "table" and rawget(mt, "__type")
        if not name or not Types or Types[name] ~= mt then return nil end
        if name == "Vector3" then return { type = name, components = { value.X, value.Y, value.Z } }
        elseif name == "Vector2" then return { type = name, components = { value.X, value.Y } }
        elseif name == "CFrame" then return { type = name, components = { value:GetComponents() } }
        elseif name == "Color3" then return { type = name, components = { value.R, value.G, value.B } }
        elseif name == "UDim" then return { type = name, components = { value.Scale, value.Offset } }
        elseif name == "UDim2" then return { type = name, components = { value.X.Scale, value.X.Offset, value.Y.Scale, value.Y.Offset } }
        elseif name == "NumberRange" then return { type = name, components = { value.Min, value.Max } }
        elseif name == "Rect" then return { type = name, components = { value.Min.X, value.Min.Y, value.Max.X, value.Max.Y } }
        elseif name == "Ray" then return { type = name, components = {
            value.Origin.X, value.Origin.Y, value.Origin.Z, value.Direction.X, value.Direction.Y, value.Direction.Z } }
        elseif name == "Region3" then return { type = name, components = {
            value.CFrame.Position.X, value.CFrame.Position.Y, value.CFrame.Position.Z, value.Size.X, value.Size.Y, value.Size.Z } }
        elseif name == "EnumItem" then return { type = name, enum = tostring(value.EnumType), name = value.Name, value = value.Value }
        elseif name == "RaycastResult" then
            local instance = value.Instance
            local props = rawget(instance, "__props")
            return { type = name, components = { value.Position.X, value.Position.Y, value.Position.Z,
                value.Normal.X, value.Normal.Y, value.Normal.Z, value.Distance },
                material = "Enum.Material." .. value.Material.Name,
                instance = { className = rawget(instance, "__class"), name = props.Name } }
        end
        return nil
    end

    local function argumentData(rec, args)
        local count = args.n or #args
        local n = math.min(count, 128)
        rec.args, rec.argTypes = {}, {}
        rec.argCount, rec.argsTruncated = count, count > n
        for i = 1, n do
            local value = args[i]
            rec.args[i] = value == nil and JSON_NULL or preview(value)
            rec.argTypes[i] = type(value)
            local data = valueData(value)
            if data then
                if not rec.argData then rec.argData = {} end
                rec.argData[tostring(i)] = data
            end
        end
        return rec
    end

    Trace.global = function(name)
        push("global", { kind = "global", name = name })
    end

    Trace.prop = function(path, key, value)
        push("prop", { kind = "prop", path = path, key = key, value = preview(value), valueData = valueData(value) })
    end

    Trace.setprop = function(path, key, value, requested, changed)
        local rec = { kind = "setprop", path = path, key = key, value = preview(value), changed = changed }
        rec.valueData = valueData(value)
        if requested ~= value then
            rec.requested = preview(requested); rec.requestedData = valueData(requested); rec.coerced = true
        end
        push("setprop", rec)
    end

    Trace.rejected = function(path, key, value, message)
        push("rejected", { kind = "rejected", path = path, key = key, requested = preview(value), message = message })
    end

    Trace.call = function(path, method, args)
        local rec = {
            kind = "call",
            path = path,
            method = method,
        }
        push("call", argumentData(rec, args or { n = 0 }))
    end

    Trace.missing = function(what, hint)
        what = tostring(what)
        local co = coroutine.running()
        local scope = callbackScopes[co]
        local capture = scope and scope.capture or nil
        local pending = pendingMissing
        if hint == nil and pending and pending.what == what and pending.co == co and pending.scope == capture then
            sequence += 1
            pending.count += 1
            pending.lastSeq, pending.lastTime = sequence, clock()
            Trace.operation("unknownGlobals")
            if pending.count >= pending.nextCheckpoint then
                flushMissing(false)
                pending.nextCheckpoint *= 2
            end
            return
        end
        push("missing", { kind = "missing", what = what, hint = hint ~= nil and preview(hint) or nil })
        if hint == nil and what:sub(1, 7) == "global " then
            pendingMissing = { what = what, co = co, thread = Trace.threadId(co), scope = capture,
                firstSeq = sequence, lastSeq = sequence, lastTime = clock(), count = 1, nextCheckpoint = 2 }
        end
    end

    flushMissing = function(complete)
        local pending = pendingMissing
        if not pending then return end
        if complete then pendingMissing = nil end
        if pending.count <= 1 then return end
        -- Checkpoints survive timeouts; count is cumulative for the run identified by firstSeq.
        push("missing-repeat", { kind = "missing-repeat", what = pending.what,
            firstSeq = pending.firstSeq, lastObservedSeq = pending.lastSeq, lastObservedTime = pending.lastTime,
            count = pending.count, repeats = pending.count - 1, cumulative = true, complete = complete,
            thread = pending.thread, scope = pending.scope })
    end

    Trace.error = function(where, message, co, original, errorTraceback, guestFrames)
        local errorValue = original ~= nil and original or message
        local rec = { kind = "error", where = where, message = preview(message), errorType = type(errorValue),
            thread = co and Trace.threadId(co) }
        if type(errorTraceback) == "string" and errorTraceback ~= "" then
            local stack = errorTraceback:gsub("^\n", "")
                :gsub("[^\n]*function observedError[^\n]*\n", "", 1)
                :gsub('%[string "[^\n]-"%](%:%d*)', "[guest]%1")
                :gsub("%f[%a][A-Za-z]:[/\\][^%s:]*", "<file>")
            rec.errorTracebackBytes = #stack
            rec.errorTracebackTruncated = #stack > 1200
            rec.errorTraceback = stack:sub(1, 1200)
        end
        if type(guestFrames) == "table" and #guestFrames > 0 then rec.errorGuestFrames = guestFrames end
        if type(errorValue) == "table" then
            local keyTypes, valueTypes, fields = {}, {}, 0
            for key, value in next, errorValue do
                fields += 1
                local keyType, valueType = type(key), type(value)
                keyTypes[keyType] = (keyTypes[keyType] or 0) + 1
                valueTypes[valueType] = (valueTypes[valueType] or 0) + 1
                if fields >= 32 then break end
            end
            local mt = getmetatable(errorValue)
            rec.errorTable = { fields = fields, truncated = fields >= 32,
                keyTypes = keyTypes, valueTypes = valueTypes,
                metatableType = type(mt) == "table" and rawget(mt, "__type") or nil,
                instanceClass = rawget(errorValue, "__class") }
        end
        if type(message) == "string" and #message > 220 then
            rec.errorBytes, rec.errorTruncated, rec.errorTail = #message, true, message:sub(-220)
        end
        push("error", rec)
    end

    Trace.httpRequest = function(url, available)
        push("http-request", { kind = "http-request", method = "GET", url = url, available = available })
    end

    
    
    
    local protected = {}
    Trace.protectedStart = function(api)
        local stats = protected[api]
        if not stats then stats = { started = 0, completed = 0, failed = 0 }; protected[api] = stats end
        stats.started += 1
    end
    Trace.protectedEnd = function(api, results, source, line)
        local stats = protected[api]
        stats.completed += 1
        if not results[1] then
            stats.failed += 1
            local failure = results[2]
            local rec = { kind = "protected-call", api = api, ok = false,
                source = source, line = line, error = preview(results[2]), errorType = type(results[2]),
                message = "Caught exception (may be an intentional probe); not an uncaught runtime error" }
            if type(failure) == "string" and #failure > 220 then
                rec.errorBytes, rec.errorTruncated, rec.errorTail = #failure, true, failure:sub(-220)
            end
            push("protected-call", rec)
        end
    end

    Trace.output = function(channel, message, values, lua)
        local rec = { kind = "output", channel = channel, message = tostring(message), lua = lua }
        if not utf8.len(rec.message) then
            rec.messageEncoding = "binary"
            rec.messageHex = rec.message:gsub(".", function(c) return string.format("%02x", string.byte(c)) end)
        end
        if values then argumentData(rec, values) end
        push("output", rec)
    end

    Trace.note = function(text)
        push("note", { kind = "note", text = text })
    end

    Trace.moduleState = function(path, state, origin, attempt, moduleId)
        push("module-state", { kind = "module-state", path = path, state = state, origin = origin,
            attempt = attempt == true, moduleId = moduleId })
    end

    Trace.scheduler = function(info)
        info.kind = "scheduler"
        push("scheduler", info, true)
    end
    Trace.task = function(action, co, api, parent, at)
        push("task", { kind = "task", action = action, thread = Trace.threadId(co),
            api = api, parentThread = parent, scheduledAt = at })
    end
    Trace.filesystem = function(info)
        info.kind = "filesystem"
        push("filesystem", info)
    end

    Trace.execution = function(results)
        local types = {}
        for i = 2, results.n do types[#types + 1] = type(results[i]) end
        push("execution", { kind = "execution", mainReturned = true, returnedTypes = types,
            returnedFunctionsInvoked = false })
    end

    Trace.limit = function(resource, limit, at, message)
        push("limit", { kind = "limit", resource = resource, limit = limit, at = at,
            message = message or ("Simulation reached the configured " .. resource .. " limit; omitted activity and unvisited callbacks are not covered") }, true)
        push("replay", { kind = "replay", line = "-- [envlog] partial trace: " .. resource .. " limit " .. tostring(limit) .. " reached" }, true)
    end

    function Trace.finish()
        for _, api in ipairs({ "pcall", "xpcall" }) do
            local stats = protected[api]
            if stats then
                push("protected-summary", { kind = "protected-summary", api = api, started = stats.started,
                    completed = stats.completed, failed = stats.failed, succeeded = stats.completed - stats.failed,
                    pending = stats.started - stats.completed }, true)
            end
        end
        push("statistics", { kind = "statistics", operations = Trace.operations, dropped = Trace.dropped,
            transport = { bytes = storedBytes, frames = #Trace.records, events = sequence,
                durable = Trace.flush ~= nil,
                byteLimit = MAX_TRACE_BYTES, eventByteLimit = MAX_EVENT_BYTES, recordLimit = LIMITS.total } }, true)
        if Trace.dropped == 0 then return end
        if oversized > 0 then
            push("limit", { kind = "limit", resource = "output-bytes", limit = MAX_TRACE_BYTES,
                recordBytes = MAX_RECORD_BYTES, eventBytes = MAX_EVENT_BYTES, dropped = oversized,
                message = "Trace byte limit reached or an individual event was too large; whole events were omitted" }, true)
        end
        if recordDrops > 0 then
            push("limit", { kind = "limit", resource = "records", limit = LIMITS.total, dropped = recordDrops,
                message = "Trace record limit reached; some observed events were omitted" }, true)
        end
        push("replay", { kind = "replay", line = "-- [envlog] partial trace: " .. tostring(Trace.dropped) .. " records omitted" }, true)
    end

    
    
    
    Trace.replay = function(line, declares)
        return push("replay", { kind = "replay", line = tostring(line), declares = declares })
    end

    Trace.callbackDefinition = function(name)
        return push("callback", { kind = "callback", name = name })
    end

    Trace.callbackStart = function(co, name)
        if callbackScopes[co] then return end
        local invocation = (callbackRuns[name] or 0) + 1
        callbackRuns[name] = invocation
        local capture = name .. ":" .. tostring(invocation)
        callbackScopes[co] = { capture = capture, name = name }
        push("callback-run", { kind = "callback-run", name = name, invocation = invocation, capture = capture,
            scope = capture, thread = Trace.threadId(co) })
    end

    Trace.callbackEnd = function(co, results)
        local scope = callbackScopes[co]
        if scope and not scope.finished and (not results[1] or coroutine.status(co) == "dead") then
            scope.finished = true
            push("callback-end", { kind = "callback-end", capture = scope.capture, scope = scope.capture,
                thread = Trace.threadId(co), ok = results[1] == true })
        end
    end

    Trace.wait = function(seconds)
        push("wait", { kind = "wait", seconds = seconds })
    end

    
    local payloadId = 0
    Trace.payload = function(info)
        payloadId += 1
        local source = info.source
        local chunks = type(source) == "string" and math.ceil(#source / 8192) or nil
        local kept = push("payload", {
            kind = "payload",
            payloadId = payloadId,
            name = info.name,
            origin = info.origin,
            moduleId = info.moduleId,
            compilerBytes = info.compilerBytes,
            normalization = info.normalization,
            bytes = info.bytes,
            entropy = info.entropy,
            keywords = info.keywords,
            verdict = info.verdict,
            compiled = info.compiled,
            compileError = info.compileError,
            fromHttpResponse = info.fromHttpResponse,
            preview = info.preview,
            sourceCapture = chunks and { id = payloadId, bytes = #source, chunks = chunks } or nil,
        })
        if not kept or not chunks then return end
        for index = 1, chunks do
            local fragment = source:sub((index - 1) * 8192 + 1, index * 8192)
            local hex = fragment:gsub(".", function(c) return string.format("%02x", string.byte(c)) end)
            if not push("payload-source", { kind = "payload-source", id = payloadId, index = index, hex = hex }) then break end
        end
    end

    
    Trace.path2d = function(path, count, results)
        local decoded = {}
        for _, r in ipairs(results) do
            decoded[#decoded + 1] = {
                name = r.name,
                bytes = #r.text,
                preview = r.text:sub(1, 80),
            }
        end
        push("path2d", {
            kind = "path2d",
            path = path,
            numbers = count,
            decoded = decoded,
        })
    end

    Trace.summary = function()
        local out = {}
        for kind, bucket in pairs(Trace.counts) do
            out[#out + 1] = { kind = kind, count = bucket.count, samples = bucket.samples, dropped = bucket.dropped }
        end
        table.sort(out, function(a, b) return a.count > b.count end)
        return out
    end

    
    local ESCAPES = {
        ['"'] = '\\"', ['\\'] = '\\\\', ['\b'] = '\\b', ['\f'] = '\\f',
        ['\n'] = '\\n', ['\r'] = '\\r', ['\t'] = '\\t',
    }

    local function jsonEscape(s)
        s = s:gsub('[%c"\\]', function(c)
            local e = ESCAPES[c]
            if e then return e end
            return string.format('\\u%04x', string.byte(c))
        end)
        return (s:gsub("[\128-\255]+", function(run)
            if utf8.len(run) then return run end
            local parts, index = {}, 1
            while index <= #run do
                local lead = string.byte(run, index)
                local count = lead >= 194 and lead <= 223 and 2 or lead >= 224 and lead <= 239 and 3
                    or lead >= 240 and lead <= 244 and 4 or 1
                local segment = run:sub(index, index + count - 1)
                if count > 1 and #segment == count and utf8.len(segment) then
                    parts[#parts + 1] = segment
                    index += count
                else
                    parts[#parts + 1] = string.format("\\u%04x", lead)
                    index += 1
                end
            end
            return table.concat(parts)
        end))
    end

    local function isArray(t)
        local n = 0
        for k in pairs(t) do
            if type(k) ~= "number" then return false end
            n = n + 1
        end
        return n == #t
    end

    local function jsonEncode(value, depth)
        depth = depth or 0
        if rawequal(value, JSON_NULL) then return "null" end
        local t = type(value)
        if value == nil then return "null" end
        if t == "boolean" then return tostring(value) end
        if t == "number" then
            if value ~= value or value == math.huge or value == -math.huge then return "null" end
            if value == math.floor(value) and math.abs(value) < 1e15 then
                return string.format("%d", value)
            end
            return string.format("%.17g", value)
        end
        if t == "string" then return '"' .. jsonEscape(value) .. '"' end
        if t == "function" or t == "userdata" or t == "thread" then return "null" end
        if t ~= "table" then return "null" end
        if depth > 6 then return '"<deep>"' end

        local mt = getmetatable(value)
        local typeName = type(mt) == "table" and rawget(mt, "__type")
        if type(typeName) == "string" then
            return '"<' .. jsonEscape(typeName) .. '>"'
        end

        if isArray(value) then
            local parts = {}
            for i = 1, #value do
                parts[i] = jsonEncode(value[i], depth + 1)
            end
            return "[" .. table.concat(parts, ",") .. "]"
        end

        local keys = {}
        for k in pairs(value) do
            if type(k) == "string" then table.insert(keys, k) end
        end
        table.sort(keys)
        local parts = {}
        for _, k in ipairs(keys) do
            parts[#parts + 1] = '"' .. jsonEscape(k) .. '":' .. jsonEncode(value[k], depth + 1)
        end
        return "{" .. table.concat(parts, ",") .. "}"
    end

    Trace.jsonEncode = jsonEncode
    Trace.REC = REC

    local function jsonDecode(str)
        local pos = 1
        local function err(msg)
            error("json: " .. msg .. " at " .. tostring(pos), 0)
        end
        local function skipWs()
            while pos <= #str and str:sub(pos, pos):match("%s") do pos = pos + 1 end
        end
        local parseValue

        local function parseString()
            pos = pos + 1
            local buf = {}
            while pos <= #str do
                local c = str:sub(pos, pos)
                if c == '"' then
                    pos = pos + 1
                    return table.concat(buf)
                elseif c == "\\" then
                    pos = pos + 1
                    local e = str:sub(pos, pos)
                    if e == "n" then buf[#buf + 1] = "\n"
                    elseif e == "t" then buf[#buf + 1] = "\t"
                    elseif e == "r" then buf[#buf + 1] = "\r"
                    elseif e == "b" then buf[#buf + 1] = "\b"
                    elseif e == "f" then buf[#buf + 1] = "\f"
                    elseif e == "u" then
                        local hex = str:sub(pos + 1, pos + 4)
                        local code = tonumber(hex, 16) or 63
                        buf[#buf + 1] = utf8.char(code)
                        pos = pos + 4
                    else
                        buf[#buf + 1] = e
                    end
                    pos = pos + 1
                else
                    buf[#buf + 1] = c
                    pos = pos + 1
                end
            end
            err("unterminated string")
        end

        local function parseNumber()
            local s, e = str:find("^-?%d+%.?%d*[eE]?[-+]?%d*", pos)
            if not s then err("bad number") end
            pos = e + 1
            return tonumber(str:sub(s, e))
        end

        parseValue = function()
            skipWs()
            local c = str:sub(pos, pos)
            if c == "{" then
                pos = pos + 1
                local obj = {}
                skipWs()
                if str:sub(pos, pos) == "}" then pos = pos + 1 return obj end
                while true do
                    skipWs()
                    local key = parseString()
                    skipWs()
                    if str:sub(pos, pos) ~= ":" then err("expected :") end
                    pos = pos + 1
                    obj[key] = parseValue()
                    skipWs()
                    local d = str:sub(pos, pos)
                    pos = pos + 1
                    if d == "}" then break end
                    if d ~= "," then err("expected , or }") end
                end
                return obj
            elseif c == "[" then
                pos = pos + 1
                local arr = {}
                skipWs()
                if str:sub(pos, pos) == "]" then pos = pos + 1 return arr end
                while true do
                    arr[#arr + 1] = parseValue()
                    skipWs()
                    local d = str:sub(pos, pos)
                    pos = pos + 1
                    if d == "]" then break end
                    if d ~= "," then err("expected , or ]") end
                end
                return arr
            elseif c == '"' then
                return parseString()
            elseif c == "t" and str:sub(pos, pos + 3) == "true" then
                pos = pos + 4
                return true
            elseif c == "f" and str:sub(pos, pos + 4) == "false" then
                pos = pos + 5
                return false
            elseif c == "n" and str:sub(pos, pos + 3) == "null" then
                pos = pos + 4
                return nil
            elseif c:match("[%d%-]") then
                return parseNumber()
            end
            err("unexpected character '" .. c .. "'")
        end

        local ok, res = pcall(parseValue)
        if not ok then return nil end
        return res
    end

    Trace.jsonDecode = jsonDecode

    return Trace
end

return makeTrace
