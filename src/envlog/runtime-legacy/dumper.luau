







local function makeDumper(Types, Trace)
    local Dumper = {
        active = false,
        lines = {},
        variables = setmetatable({}, { __mode = "k" }),
        expressions = setmetatable({}, { __mode = "k" }),
        counters = {},
        callbacks = setmetatable({}, { __mode = "k" }),
        threadCallbacks = setmetatable({}, { __mode = "k" }),
        nextCallback = 0,
    }

    local RESERVED = {}
    for word in ("and break do else elseif end false for function if in local nil not or repeat return then true until while continue"):gmatch("%S+") do
        RESERVED[word] = true
    end

    local serializationContext
    local function quote(value)
        value = tostring(value)
        local context = serializationContext
        if context and #value > context.bytes then context.truncated = true; return "nil" end
        local quoted = string.format("%q", value):gsub("[\127-\255]", function(byte)
            return string.format("\\%03d", string.byte(byte))
        end)
        if context then
            if #quoted > context.bytes then context.truncated = true; return "nil" end
            context.bytes -= #quoted
        end
        return quoted
    end

    local function cleanName(value)
        local name = tostring(value or "value")
        name = name:gsub("[^%w_]", "_")
        name = name:gsub("^_+", "")
        if name == "" then name = "value" end
        if name:match("^%d") then name = "v_" .. name end
        if RESERVED[name] then name = name .. "_value" end
        return name
    end

    local function nextName(hint)
        local base = cleanName(hint)
        Dumper.counters[base] = (Dumper.counters[base] or 0) + 1
        local n = Dumper.counters[base]
        if n == 1 then return base end
        return base .. tostring(n)
    end

    local function emit(line)
        if not Dumper.active or line == nil or line == "" then return end
        line = tostring(line)
        local declares = line:match("^local ([%a_][%w_]*) = ")
        if Trace.replay and not Trace.replay(line, declares) then return end
        table.insert(Dumper.lines, line)
    end

    local function callbackName(fn)
        local name = Dumper.callbacks[fn]
        if name then return name end
        Dumper.nextCallback += 1
        name = "__envlog_callback_" .. tostring(Dumper.nextCallback)
        Dumper.callbacks[fn] = name
        Trace.callbackDefinition(name)
        return name
    end

    local function typeName(value)
        if type(value) ~= "table" then return nil end
        local mt = getmetatable(value)
        if type(mt) == "table" then
            local name = rawget(mt, "__type")
            if name and Types[name] == mt then return name end
        end
        return nil
    end

    local MAX_VALUE_NODES, MAX_VALUE_ENTRIES, MAX_VALUE_DEPTH = 128, 2048, 32
    local PARAMETER_KEYS = { "FilterType", "FilterDescendantsInstances", "IncludeInstances", "ExcludeInstances",
        "CollisionGroup", "RespectCanCollide", "BruteForceAllSlow", "IgnoreWater", "MaxParts", "Tolerance", "Margin", "SizeGradient" }
    local COLLECTION_TYPES = { NumberSequence = true, ColorSequence = true, RaycastParams = true, OverlapParams = true }
    local function isInstance(value)
        return Dumper.isInstance and Dumper.isInstance(value)
    end

    local function collectValue(value, context, depth)
        local kind = type(value)
        if kind ~= "table" and kind ~= "buffer" then return end
        if Dumper.expressions[value] or isInstance(value) then return end
        local name = typeName(value)
        if name then
            if context.typed[value] then return end
            context.typed[value] = true
            if depth > MAX_VALUE_DEPTH then context.truncated = true; return end
            if name == "NumberSequence" or name == "ColorSequence" then
                collectValue(value.Keypoints, context, depth + 1)
            elseif name == "RaycastParams" or name == "OverlapParams" then
                local data = Types.queryParamsData(value, name)
                for _, key in ipairs(PARAMETER_KEYS) do collectValue(data[key], context, depth + 1) end
            end
            return
        end
        if Types.valueType(value) == "DateTime" then return end
        if context.ids[value] then context.shared = true; return end
        if #context.nodes >= MAX_VALUE_NODES or depth > MAX_VALUE_DEPTH then context.truncated = true; return end
        local node = { value = value, entries = {}, kind = kind }
        context.nodes[#context.nodes + 1] = node
        context.ids[value] = #context.nodes
        context.snapshots[value] = node
        if kind == "buffer" then
            if buffer.len(value) > 262144 then context.truncated = true; node.omitted = true end
            return
        end
        for key, item in next, value do
            if context.entries >= MAX_VALUE_ENTRIES then context.truncated = true; break end
            context.entries += 1
            node.entries[#node.entries + 1] = { key, item }
            collectValue(key, context, depth + 1)
            collectValue(item, context, depth + 1)
        end
    end

    local serialize
    serialize = function(value, depth, seen)
        depth = depth or 0
        seen = seen or serializationContext or {}
        local kind = type(value)
        if seen.graph and seen.ids[value] then return "__envlog_values[" .. tostring(seen.ids[value]) .. "]" end
        if kind == "vector" then return ("Vector3.new(%.17g, %.17g, %.17g)"):format(value.x, value.y, value.z) end
        if value == nil then return "nil" end
        if kind == "string" then return quote(value) end
        if kind == "boolean" then return tostring(value) end
        if kind == "number" then
            if value ~= value then return "0/0" end
            if value == math.huge then return "math.huge" end
            if value == -math.huge then return "-math.huge" end
            if value == math.floor(value) and math.abs(value) < 9007199254740992 then
                return string.format("%.0f", value)
            end
            return string.format("%.17g", value)
        end
        if kind == "function" then return Dumper.callbacks[value] or "function(...) end" end
        if kind == "thread" then return Dumper.expressions[value] or "nil" end
        if kind == "buffer" then
            if buffer.len(value) > 262144 then seen.truncated = true; return "nil" end
            local bytes = quote(buffer.tostring(value))
            return bytes == "nil" and "nil" or "buffer.fromstring(" .. bytes .. ")"
        end
        if Types.valueType(value) == "DateTime" then
            return "DateTime.fromUnixTimestampMillis(" .. serialize(value.UnixTimestampMillis) .. ")"
        end
        local expression = (kind == "table" or kind == "userdata") and Dumper.expressions[value]
        if expression then return expression end
        if kind ~= "table" then return "nil" end

        local robloxType = typeName(value)
        if robloxType == "Vector2" then
            return string.format("Vector2.new(%s, %s)", serialize(value.X), serialize(value.Y))
        elseif robloxType == "Vector3" then
            return string.format("Vector3.new(%s, %s, %s)", serialize(value.X), serialize(value.Y), serialize(value.Z))
        elseif robloxType == "Color3" then
            return string.format("Color3.new(%s, %s, %s)", serialize(value.R), serialize(value.G), serialize(value.B))
        elseif robloxType == "Color3uint8" then
            return string.format("Color3uint8.new(%s, %s, %s)", serialize(value.R), serialize(value.G), serialize(value.B))
        elseif robloxType == "UDim" then
            return string.format("UDim.new(%s, %s)", serialize(value.Scale), serialize(value.Offset))
        elseif robloxType == "UDim2" then
            local x, y = value.X or {}, value.Y or {}
            return string.format("UDim2.new(%s, %s, %s, %s)",
                serialize(x.Scale or 0), serialize(x.Offset or 0),
                serialize(y.Scale or 0), serialize(y.Offset or 0))
        elseif robloxType == "CFrame" then
            local p = value.Position or {}
            local parts = {
                serialize(p.X or 0), serialize(p.Y or 0), serialize(p.Z or 0),
            }
            local identity = value[1] == 1 and value[2] == 0 and value[3] == 0
                and value[4] == 0 and value[5] == 1 and value[6] == 0
                and value[7] == 0 and value[8] == 0 and value[9] == 1
            if not identity then
                for i = 1, 9 do parts[#parts + 1] = serialize(value[i] or 0) end
            end
            return "CFrame.new(" .. table.concat(parts, ", ") .. ")"
        elseif robloxType == "Rect" then
            return string.format("Rect.new(%s, %s, %s, %s)",
                serialize(value.Min.X), serialize(value.Min.Y),
                serialize(value.Max.X), serialize(value.Max.Y))
        elseif robloxType == "Ray" then
            return string.format("Ray.new(%s, %s)", serialize(value.Origin), serialize(value.Direction))
        elseif robloxType == "NumberRange" then
            return string.format("NumberRange.new(%s, %s)", serialize(value.Min), serialize(value.Max))
        elseif robloxType == "Content" then
            if value.Uri then return "Content.fromUri(" .. serialize(value.Uri) .. ")" end
            if value.Object then return "Content.fromObject(" .. serialize(value.Object) .. ")" end
            return "Content.none"
        elseif robloxType == "Region3" then
            return string.format("Region3.new(%s, %s)", serialize(value.CFrame.Position - value.Size / 2),
                serialize(value.CFrame.Position + value.Size / 2))
        elseif robloxType == "Region3int16" then
            return string.format("Region3int16.new(%s, %s)", serialize(value.Min), serialize(value.Max))
        elseif robloxType == "Vector3int16" or robloxType == "Vector2int16" then
            local parts = { serialize(value.X), serialize(value.Y) }
            if robloxType == "Vector3int16" then parts[#parts + 1] = serialize(value.Z) end
            return robloxType .. ".new(" .. table.concat(parts, ", ") .. ")"
        elseif robloxType == "PathWaypoint" then
            return string.format("PathWaypoint.new(%s, %s, %s)", serialize(value.Position), serialize(value.Action), serialize(value.Label))
        elseif robloxType == "FloatCurveKey" or robloxType == "RotationCurveKey" then
            return string.format("%s.new(%s, %s, %s)", robloxType, serialize(value.Time), serialize(value.Value), serialize(value.Interpolation))
        elseif robloxType == "SecurityCapabilities" then
            local items = {}
            for _, item in ipairs(Types.Enum.SecurityCapability:GetEnumItems()) do
                if value:Contains(item) then items[#items + 1] = serialize(item) end
            end
            return "SecurityCapabilities.new(" .. table.concat(items, ", ") .. ")"
        elseif robloxType == "EnumItem" then
            for enumName, enum in pairs(Types.Enum) do
                if value.EnumType == enum then return "Enum." .. enumName .. "." .. value.Name end
            end
            return "nil --[[ EnumItem: " .. tostring(value.Name or "Unknown") .. " ]]"
        elseif robloxType == "BrickColor" then
            return "BrickColor.new(" .. quote(value.Name) .. ")"
        elseif robloxType == "NumberSequenceKeypoint" then
            return string.format("NumberSequenceKeypoint.new(%s, %s, %s)", serialize(value.Time), serialize(value.Value), serialize(value.Envelope))
        elseif robloxType == "ColorSequenceKeypoint" then
            return string.format("ColorSequenceKeypoint.new(%s, %s)", serialize(value.Time), serialize(value.Value))
        elseif robloxType == "NumberSequence" or robloxType == "ColorSequence" then
            return robloxType .. ".new(" .. serialize(value.Keypoints, depth + 1, seen) .. ")"
        elseif robloxType == "PhysicalProperties" then
            return string.format("PhysicalProperties.new(%s, %s, %s, %s, %s)", serialize(value.Density),
                serialize(value.Friction), serialize(value.Elasticity), serialize(value.FrictionWeight), serialize(value.ElasticityWeight))
        elseif robloxType == "TweenInfo" then
            return string.format("TweenInfo.new(%s, %s, %s, %s, %s, %s)", serialize(value.Time),
                serialize(value.EasingStyle), serialize(value.EasingDirection), serialize(value.RepeatCount),
                serialize(value.Reverses), serialize(value.DelayTime))
        elseif robloxType == "Path2DControlPoint" then
            return string.format("Path2DControlPoint.new(%s, %s, %s)",
                serialize(value.Position), serialize(value.LeftTangent), serialize(value.RightTangent))
        elseif robloxType == "RaycastParams" or robloxType == "OverlapParams" then
            local data = Types.queryParamsData(value, robloxType)
            local assignments = { "local p = " .. robloxType .. ".new()" }
            for _, key in ipairs(PARAMETER_KEYS) do
                if data[key] ~= nil then assignments[#assignments + 1] = "p." .. key .. " = " .. serialize(data[key], depth + 1, seen) end
            end
            return "(function() " .. table.concat(assignments, "; ") .. "; return p end)()"
        end

        if isInstance(value) then
            local className = rawget(value, "__class") or "Instance"
            return Dumper.expressions[value] or ("nil --[[ " .. tostring(className) .. " ]]" )
        end

        if depth >= MAX_VALUE_DEPTH or seen[value] then seen.truncated = true; return "{}" end
        seen[value] = true
        local entries = {}
        local snapshot = seen.snapshots and seen.snapshots[value]
        if not snapshot and seen.nodes then
            if seen.graph then seen.truncated = true; seen[value] = nil; return "{}" end
            collectValue(value, seen, depth)
            snapshot = seen.snapshots[value]
        end
        local items = snapshot and snapshot.entries or {}
        if not snapshot then
            if seen.nodes then seen.truncated = true
            else
                for key, item in next, value do
                    if #items >= MAX_VALUE_ENTRIES then seen.truncated = true; break end
                    items[#items + 1] = { key, item }
                end
            end
        end
        for _, pair in ipairs(items) do
            local key, item = pair[1], pair[2]
            local k
            if type(key) == "string" and #key <= 128 and key:match("^[A-Za-z_][A-Za-z0-9_]*$") and not RESERVED[key] then
                k = key
            else
                local encoded = serialize(key, depth + 1, seen)
                if encoded ~= "nil" then k = "[" .. encoded .. "]" else seen.truncated = true end
            end
            if k then entries[#entries + 1] = k .. " = " .. serialize(item, depth + 1, seen) end
        end
        seen[value] = nil
        return "{ " .. table.concat(entries, ", ") .. " }"
    end

    local function serializeArguments(values)
        local context = { ids = {}, nodes = {}, snapshots = {}, typed = {}, entries = 0, bytes = 512 * 1024 }
        local count = math.min(values.n or #values, 512)
        if count < (values.n or #values) then context.truncated = true end
        for index = 1, count do collectValue(values[index], context, 0) end
        context.graph = context.shared == true
        local previous = serializationContext
        serializationContext = context
        local parts = {}
        if context.graph then
            local initial, assignments, deferred = {}, {}, {}
            for index, node in ipairs(context.nodes) do
                if node.kind == "buffer" then
                    local bytes = not node.omitted and quote(buffer.tostring(node.value)) or "nil"
                    node.omitted = bytes == "nil"
                    initial[index] = node.omitted and "nil" or "buffer.fromstring(" .. bytes .. ")"
                else initial[index] = "{}" end
            end
            for index, node in ipairs(context.nodes) do
                for _, pair in ipairs(node.entries) do
                    local keyNode = context.snapshots[pair[1]]
                    local key = serialize(pair[1])
                    if key ~= "nil" and not (keyNode and keyNode.omitted) then
                        local destination = (COLLECTION_TYPES[typeName(pair[1])] or COLLECTION_TYPES[typeName(pair[2])]) and deferred or assignments
                        destination[#destination + 1] = "__envlog_values[" .. tostring(index) .. "][" .. key .. "] = " .. serialize(pair[2])
                    else context.truncated = true end
                end
            end
            for _, assignment in ipairs(deferred) do assignments[#assignments + 1] = assignment end
            parts[#parts + 1] = "(function() local __envlog_values = { " .. table.concat(initial, ", ") .. " }; "
                .. table.concat(assignments, "; ") .. (#assignments > 0 and "; " or "") .. "return "
        end
        local arguments = {}
        for index = 1, count do arguments[index] = serialize(values[index]) end
        local expression = table.concat(arguments, ", ")
        parts[#parts + 1] = count > 128 and ("table.unpack({ " .. expression .. " }, 1, " .. tostring(count) .. ")") or expression
        if context.graph then parts[#parts + 1] = " end)()" end
        serializationContext = previous
        if context.truncated then
            Trace.limit("serialization", MAX_VALUE_ENTRIES, nil,
                "A value snapshot exceeded its table, depth, byte, buffer or argument budget; reconstructed arguments are incomplete")
        end
        return table.concat(parts)
    end

    local function register(value, expression, hint)
        if type(value) ~= "table" and type(value) ~= "userdata" and type(value) ~= "thread" then return expression end
        if Dumper.expressions[value] then return Dumper.expressions[value] end
        Dumper.expressions[value] = expression
        if hint then Dumper.variables[value] = cleanName(hint) end
        return expression
    end

    local function ensure(value, hint, rhs)
        if type(value) ~= "table" and type(value) ~= "userdata" and type(value) ~= "thread" then return serialize(value) end
        local expression = Dumper.expressions[value]
        if expression then return expression end
        local name = nextName(hint or (type(value) == "table" and rawget(value, "__class")) or "value")
        Dumper.variables[value] = name
        Dumper.expressions[value] = name
        if rhs then emit("local " .. name .. " = " .. rhs) end
        return name
    end

    function Dumper.start(roots)
        Dumper.active = true
        Dumper.lines = {}
        if roots then
            if roots.game then register(roots.game, "game", "game") end
            if roots.workspace then register(roots.workspace, "workspace", "workspace") end
            if roots.script then register(roots.script, "script", "script") end
        end
        emit("-- reconstructed environment activity")
    end

    function Dumper.stop()
        Dumper.active = false
    end

    function Dumper.register(value, expression, hint)
        return register(value, expression, hint)
    end

    function Dumper.onCreate(instance, className)
        if not Dumper.active then return end
        Trace.operation("constructors")
        local name = ensure(instance, className)
        emit("local " .. name .. " = Instance.new(" .. quote(className) .. ")")
    end

    function Dumper.onDrawingCreate(object, className)
        if not Dumper.active then return end
        ensure(object, "Drawing" .. className, "Drawing.new(" .. quote(className) .. ")")
    end

    function Dumper.onRead(owner, key, value)
        if not Dumper.active or type(value) ~= "table" or not rawget(value, "__class") then return end
        if Dumper.expressions[value] then return end
        local ownerExpr = Dumper.expressions[owner]
        if not ownerExpr then return end
        local access
        if tostring(key):match("^[A-Za-z_][A-Za-z0-9_]*$") then
            access = ownerExpr .. "." .. tostring(key)
        else
            access = ownerExpr .. "[" .. quote(key) .. "]"
        end
        ensure(value, rawget(value, "__class") or key, access)
    end

    function Dumper.onSet(owner, key, value)
        if not Dumper.active then return end
        local ownerExpr = Dumper.expressions[owner]
        if not ownerExpr then
            ownerExpr = ensure(owner, rawget(owner, "__class") or "object")
        end
        local lhs
        if tostring(key):match("^[A-Za-z_][A-Za-z0-9_]*$") then
            lhs = ownerExpr .. "." .. tostring(key)
        else
            lhs = ownerExpr .. "[" .. quote(key) .. "]"
        end
        emit(lhs .. " = " .. serializeArguments(table.pack(value)), true)
    end

    function Dumper.onCall(owner, method, args, results)
        if not Dumper.active then return end
        local ownerExpr = Dumper.expressions[owner]
        if not ownerExpr then ownerExpr = ensure(owner, rawget(owner, "__class") or "object") end
        local call = ownerExpr .. ":" .. tostring(method) .. "(" .. serializeArguments(args or { n = 0 }) .. ")"

        local first = results and results[1] or nil
        if type(first) == "table" and (isInstance(first) or typeName(first) == "RaycastResult") and not Dumper.expressions[first] then
            local hint = rawget(first, "__class") or "RaycastResult"
            if method == "GetService" and args and type(args[1]) == "string" then hint = args[1] end
            local name = ensure(first, hint)
            emit("local " .. name .. " = " .. call)
        else
            emit(call, true)
        end
    end

    function Dumper.onRejected(owner, key, message)
        local expression = Dumper.expressions[owner] or "Instance"
        emit("-- rejected " .. expression .. "." .. tostring(key):gsub("[\r\n]", " ")
            .. ": " .. tostring(message):gsub("[\r\n]", " "), true)
    end

    local function signalAccess(owner, eventName)
        local ownerExpr = Dumper.expressions[owner]
        if not ownerExpr then return nil end
        local access = tostring(eventName):match("^[%a_][%w_]*$") and ownerExpr .. "." .. eventName
            or ownerExpr .. "[" .. quote(eventName) .. "]"
        if tostring(eventName):sub(1, 4) == "Prop" then
            access = ownerExpr .. ":GetPropertyChangedSignal(" .. quote(eventName:sub(5)) .. ")"
        elseif tostring(eventName):sub(1, 4) == "Attr" and eventName ~= "AttributeChanged" then
            access = ownerExpr .. ":GetAttributeChangedSignal(" .. quote(eventName:sub(5)) .. ")"
        end
        return access
    end

    function Dumper.onSignal(owner, eventName, callback, connection, method)
        if not Dumper.active then return end
        local access = signalAccess(owner, eventName)
        if not access then return end
        local call = access .. ":" .. (method or "Connect") .. "(" .. callbackName(callback) .. ")"
        if connection then
            local name = ensure(connection, "connection")
            emit("local " .. name .. " = " .. call)
        else
            emit(call)
        end
    end

    function Dumper.onFireSignal(owner, eventName, args)
        if not Dumper.active then return end
        local access = signalAccess(owner, eventName)
        if access then emit("firesignal(" .. access .. (args.n > 0 and ", " .. serializeArguments(args) or "") .. ")") end
    end

    function Dumper.onConnectionView(view, owner, eventName, index)
        if not Dumper.active then return end
        local access = signalAccess(owner, eventName)
        if access then ensure(view, "connectionView", "getconnections(" .. access .. ")[" .. tostring(index) .. "]") end
    end

    function Dumper.onConnectionAction(view, method, args)
        if not Dumper.active then return end
        local expression = Dumper.expressions[view]
        if expression then emit(expression .. ":" .. method .. "(" .. serializeArguments(args or { n = 0 }) .. ")") end
    end

    function Dumper.onDisconnect(connection)
        if not Dumper.active then return end
        local expression = Dumper.expressions[connection]
        if expression then emit(expression .. ":Disconnect()") end
    end

    function Dumper.serialize(value)
        return serializeArguments(table.pack(value))
    end
    function Dumper.arguments(args) return serializeArguments(args) end

    function Dumper.output(channel, values)
        if not Dumper.active then return nil end
        return channel .. "(" .. serializeArguments(values) .. ")"
    end

    function Dumper.captureThread(co, fn)
        if Dumper.active and Dumper.callbacks[fn] then Dumper.threadCallbacks[co] = Dumper.callbacks[fn] end
    end

    function Dumper.beginThread(co)
        local name = Dumper.threadCallbacks[co]
        if name then Trace.callbackStart(co, name) end
    end

    function Dumper.onTask(api, co, fn, args, seconds)
        if not Dumper.active then return end
        local target = type(fn) == "function" and callbackName(fn) or Dumper.expressions[fn]
        if not target then return end
        local argv = {}
        if seconds ~= nil then argv[#argv + 1] = serialize(seconds) end
        argv[#argv + 1] = target
        if args.n > 0 then argv[#argv + 1] = serializeArguments(args) end
        local call = "task." .. api .. "(" .. table.concat(argv, ", ") .. ")"
        if Dumper.expressions[co] then emit(call)
        else ensure(co, "thread", call) end
        Dumper.captureThread(co, fn)
    end

    function Dumper.onCancel(co)
        local expression = Dumper.expressions[co]
        if expression then emit("task.cancel(" .. expression .. ")") end
    end

    function Dumper.source()
        return table.concat(Dumper.lines, "\n")
    end

    return Dumper
end

return makeDumper
