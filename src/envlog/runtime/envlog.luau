










local function makeEnvLogger(Types, Path2D, Instances, World, Trace, Config, Analysis, Dumper, makeModules, makeFilesystem, installSupport, codecs)
    local Vector2, Vector3, CFrame = Types.Vector2, Types.Vector3, Types.CFrame
    local Color3, UDim, UDim2, Enum = Types.Color3, Types.UDim, Types.UDim2, Types.Enum
    local Rect, Region3, Ray = Types.Rect, Types.Region3, Types.Ray
    local BrickColor, TweenInfo, Random = Types.BrickColor, Types.TweenInfo, Types.Random

    local EnvLogger = {}

    
    local G = {}
    local ENV
    local Modules
    local filesystemSummary
    local READONLY = setmetatable({}, { __mode = "k" })
    Types.setRandomReadonlyCheck(function(t) return READONLY[t] == true end)
    local CLOSURE_NAMES = setmetatable({}, { __mode = "k" })
    local FUNCTION_HASHES = setmetatable({}, { __mode = "k" })
    local HASH_FUNCTIONS = {}
    local GC_FUNCTIONS, GC_TABLES = {}, {}
    local GC_FUNCTION_SET = setmetatable({}, { __mode = "k" })
    local GC_TABLE_SET = setmetatable({}, { __mode = "k" })
    local THREAD_IDENTITIES = setmetatable({}, { __mode = "k" })
    local function threadIdentity() return THREAD_IDENTITIES[coroutine.running()] or 8 end
    local REGISTRY = {}
    local RAW_METATABLES = setmetatable({}, { __mode = "k" })
    local OBSERVER_FRAMES = setmetatable({}, { __mode = "k" })
    local TABLE_IDS = setmetatable({}, { __mode = "k" })
    local NEXT_TABLE_ID = 0x10000000
    local HOOKED_FUNCTIONS = setmetatable({}, { __mode = "k" })
    local MEMORY_CATEGORIES = setmetatable({}, { __mode = "k" })
    local function defaultMemoryCategory()
        local props = type(G.script) == "table" and rawget(G.script, "__props")
        return props and props.Name or "Script"
    end

    
    
    
    local NATIVE_FUNCTIONS = setmetatable({}, { __mode = "k" })
    local ERROR_ORIGINS = setmetatable({}, { __mode = "k" })
    local function recordRuntimeError(where, message, co, original)
        local value = original ~= nil and original or message
        local origin = (type(value) == "table" or type(value) == "userdata") and ERROR_ORIGINS[value] or nil
        if origin then ERROR_ORIGINS[value] = nil end
        Trace.error(where, message, co, original, origin and origin.traceback, origin and origin.guestFrames)
    end
    local function registerNative(fn, name, executor)
        if type(fn) ~= "function" then return end
        local info = NATIVE_FUNCTIONS[fn]
        if not info then
            info = { name = name or "", executor = false, nparams = 0, isvararg = true }
            NATIVE_FUNCTIONS[fn] = info
        end
        if executor ~= nil then info.executor = executor end
        return info
    end

    local function nativeInfo(fn)
        local info = NATIVE_FUNCTIONS[fn]
        if info then return info end
        local modeledName = Instances.methodFunctionName(fn) or Types.nativeFunctionName(fn)
        if modeledName then
            info = registerNative(fn, modeledName, false)
            info.nparams, info.isvararg = 0, true
            return info
        end
        if type(fn) == "function" and debug.info(fn, "s") == "[C]" then
            return registerNative(fn, debug.info(fn, "n"), false)
        end
        return nil
    end

    local nativeGuestHook = __envlog_guesthook
    local nativeReflect = __envlog_reflect
    local nativeStack = __envlog_stack

    local function registerLibrary(lib)
        if type(lib) ~= "table" then return end
        for key, fn in pairs(lib) do
            if type(fn) == "function" then registerNative(fn, tostring(key), false) end
        end
    end

    local function setGlobal(name, value, executor)
        G[name] = value
        registerNative(value, name, executor)
    end

    
    
    
    local function wrapGlobal(name, fn)
        if type(fn) ~= "function" then return fn end
        return function(...)
            Trace.call("global", name, table.pack(...))
            return fn(...)
        end
    end

    
    
    
    local function wrapTable(name, tbl, keys)
        if type(tbl) ~= "table" then return tbl end
        
        local copy = {}
        for k, v in pairs(tbl) do copy[k] = v end
        for _, key in ipairs(keys) do
            local value = copy[key]
            if type(value) == "function" then
                copy[key] = function(...)
                    Trace.call("global", name .. "." .. key, table.pack(...))
                    return value(...)
                end
            end
        end
        return copy
    end

    
    
    local BASE_TIME = Config.baseUnixTime or 1735689600 
    local CLOCK = 0
    Types.setDateTimeClock(function() return BASE_TIME * 1000 + math.floor(CLOCK * 1000 + 1e-6) end)

    local function now()
        return CLOCK
    end
    Trace.setClock(now)

    local ByCo = {}      
    local CHILD_WAITS = setmetatable({}, { __mode = "k" })

    
    local function safeToString(v)
        
        
        return tostring(v)
    end

    local function hookedPrint(...)
        local values = table.pack(...)
        local parts = {}
        for i = 1, values.n do
            parts[#parts + 1] = safeToString(values[i])
        end
        local message = table.concat(parts, "\t")
        Trace.output("print", message, values, Dumper and Dumper.output("print", values))
        if World.publishOutput then World.publishOutput(message, Enum.MessageType.MessageOutput, now()) end
        return nil
    end

    local function hookedWarn(...)
        local values = table.pack(...)
        local parts = {}
        for i = 1, values.n do
            parts[#parts + 1] = safeToString(values[i])
        end
        local message = table.concat(parts, "\t")
        Trace.output("warn", message, values, Dumper and Dumper.output("warn", values))
        if World.publishOutput then World.publishOutput(message, Enum.MessageType.MessageWarning, now()) end
        return nil
    end

    
    local GENV = {}
    local isUserFunction
    local sandboxDebugInfo

    local function hookMethod(target, method, fn)
        if type(target) == "string" then
            
            local name, replacement = target, method
            local prev = rawget(G, name)
            if type(prev) ~= "function" or type(replacement) ~= "function" then
                error("hookfunction: named global and replacement must be functions", 2)
            end
            G[name] = function(...)
                Trace.call("global", name, table.pack(...))
                return replacement(prev, ...)
            end
            HOOKED_FUNCTIONS[G[name]] = true
            rawset(ENV, name, G[name])
            return prev
        end
        if method == "__namecall" then
            
            
            local prev = Instances.setNameCallHook(target, function(self, ...)
                return fn(self, ...)
            end)
            if prev == nil then
                
                return function(self, ...)
                    return Instances.plainDispatch(self, "__namecall", ...)
                end
            end
            return prev
        end
        if type(target) == "function" then
            if type(method) ~= "function" then error("hookfunction: replacement must be a function", 2) end
            local previous = Instances.hookMethodFunction(target, method)
            if previous then return previous end
            if not nativeGuestHook or not isUserFunction(target) then
                error("hookfunction: guest Lua closure expected", 2)
            end
            local snapshot = nativeGuestHook(target, method)
            HOOKED_FUNCTIONS[target] = true
            return snapshot
        end
        Trace.missing("hookmetamethod", tostring(method))
        return nil
    end

    
    
    
    
    
    
    
    
    
    ENV = setmetatable({}, {
        __index = G,
    })
    local SANDBOX_ENVS = setmetatable({ [ENV] = true }, { __mode = "k" })
    isUserFunction = function(fn)
        return type(fn) == "function" and SANDBOX_ENVS[getfenv(fn)] == true and not nativeInfo(fn)
    end

    setmetatable(G, {
        __index = function(_, key)
            Trace.missing("global " .. tostring(key), nil)
            return nil
        end,
    })
    
    local function installDrawing()
        
        
        local states = setmetatable({}, { __mode = "k" })
        local active = {}
        local drawing = { Fonts = { UI = 0, System = 1, Plex = 2, Monospace = 3 } }
        local zero, white = Vector2.new(), Color3.new(1, 1, 1)
        local defaults = {
            Image = { Position = zero, Size = zero, Data = "", Rounding = 0 },
            Line = { From = zero, To = zero, Thickness = 1 },
            Text = { Text = "", Position = zero, Size = 16, Center = false, Outline = false,
                OutlineColor = Color3.new(), Font = 0, TextBounds = zero },
            Circle = { Position = zero, Radius = 0, NumSides = 32, Thickness = 1, Filled = false },
            Square = { Position = zero, Size = zero, Thickness = 1, Filled = false },
            Quad = { PointA = zero, PointB = zero, PointC = zero, PointD = zero, Thickness = 1, Filled = false },
            Triangle = { PointA = zero, PointB = zero, PointC = zero, Thickness = 1, Filled = false },
        }
        local function stateFor(object)
            local state = states[object]
            if not state then error("Drawing object expected", 3) end
            return state
        end
        local function remove(object)
            local state = stateFor(object)
            if state.removed then return end
            state.removed, state.props.Visible = true, false
            active[object] = nil
            Trace.call(state.path, "Remove", { n = 0 })
            if Dumper then Dumper.onCall(object, "Remove", { n = 0 }) end
        end
        registerNative(remove, "Remove", true)
        local count, notice = 0, false
        drawing.new = function(className)
            if type(className) ~= "string" then error("invalid argument #1 to 'new' (string expected)", 2) end
            local template = defaults[className]
            if not template then error("invalid Drawing type '" .. className .. "'", 2) end
            if not notice then
                notice = true
                Trace.note("Drawing objects are simulated; no pixels are rendered or image data decoded; TextBounds uses approximate metrics")
            end
            count += 1
            local object = newproxy(true)
            local props = table.clone(template)
            props.Visible, props.ZIndex, props.Transparency, props.Color = false, 0, 1, white
            local state = { props = props, path = "Drawing." .. className .. count, removed = false }
            states[object] = state
            active[object] = true
            local mt = getmetatable(object)
            mt.__metatable = "Drawing"
            mt.__tostring = function() return "Drawing<" .. className .. ">" end
            mt.__index = function(_, key)
                if key == "Remove" or key == "Destroy" then return remove end
                local value = props[key]
                if value == nil then error(tostring(key) .. " is not a valid Drawing." .. className .. " property", 2) end
                Trace.prop(state.path, key, value)
                return value
            end
            mt.__newindex = function(_, key, value)
                local old = props[key]
                local message
                if state.removed then message = "Drawing object has been removed"
                elseif old == nil then message = tostring(key) .. " is not a valid Drawing." .. className .. " property"
                elseif key == "TextBounds" then message = "TextBounds is read only"
                elseif type(old) == "table" then
                    local mt = getmetatable(old)
                    if getmetatable(value) ~= mt then message = mt.__type .. " expected" end
                elseif type(value) ~= type(old) then message = type(old) .. " expected"
                elseif type(value) == "number" and (value ~= value or math.abs(value) == math.huge) then message = "finite number expected"
                end
                if message then
                    Trace.rejected(state.path, key, value, message)
                    if Dumper then Dumper.onRejected(object, key, message) end
                    error(message, 2)
                end
                props[key] = value
                if className == "Text" and (key == "Text" or key == "Size" or key == "Font") then
                    local width, lines = 0, 0
                    for line in (props.Text .. "\n"):gmatch("(.-)\n") do
                        width, lines = math.max(width, #line), lines + 1
                    end
                    props.TextBounds = Vector2.new(width * props.Size * 0.5, lines * props.Size)
                end
                Trace.setprop(state.path, key, value, value, old ~= value)
                if Dumper then Dumper.onSet(object, key, value) end
            end
            Trace.call("Drawing", "new", { n = 1, className })
            if Dumper then Dumper.onDrawingCreate(object, className) end
            return object
        end
        drawing.clear = function()
            for object in pairs(active) do remove(object) end
        end
        for key, fn in pairs(drawing) do
            if type(fn) == "function" then registerNative(fn, key, true) end
        end
        setGlobal("Drawing", drawing)
    end

    local function buildGlobals()
        setGlobal("game", World.game)
        setGlobal("workspace", World.workspace)
        setGlobal("Workspace", World.workspace)
        setGlobal("InstanceHandle", Instances.InstanceHandle)
        setGlobal("Instance", {
            new = function(className, parent)
                if type(className) ~= "string" then error("invalid argument #1 to 'new' (string expected)", 2) end
                if parent ~= nil and not Instances.isInstance(parent) then error("invalid argument #2 to 'new' (Instance expected)", 2) end
                if Instances.hasClass(className) then
                    local instanceClass = false
                    for _, cls in ipairs(Instances.classChain(className)) do
                        if cls.name == "Instance" then instanceClass = true; break end
                    end
                    if not instanceClass then error("Unable to create an Instance of type " .. tostring(className), 2) end
                end
                local inst = Instances.newInstance(className)
                if parent ~= nil then inst.Parent = parent end
                return inst
            end,
        })
        setGlobal("Vector2", Vector2)
        setGlobal("Vector3", Vector3)
        setGlobal("CFrame", CFrame)
        setGlobal("Color3", Color3)
        setGlobal("Color3uint8", Types.Color3uint8)
        setGlobal("UDim", UDim)
        setGlobal("UDim2", UDim2)
        setGlobal("Rect", Rect)
        setGlobal("Region3", Region3)
        for _, name in ipairs({ "Region3int16", "RaycastParams", "OverlapParams", "PathWaypoint",
            "FloatCurveKey", "RotationCurveKey", "CatalogSearchParams", "DockWidgetPluginGuiInfo",
            "CoordinateFrame", "SecurityCapabilities", "Content" }) do
            setGlobal(name, Types[name])
        end
        setGlobal("Ray", Ray)
        setGlobal("NumberRange", Types.NumberRange)
        setGlobal("NumberSequence", Types.NumberSequence)
        setGlobal("NumberSequenceKeypoint", Types.NumberSequenceKeypoint)
        setGlobal("ColorSequence", Types.ColorSequence)
        setGlobal("ColorSequenceKeypoint", Types.ColorSequenceKeypoint)
        setGlobal("Vector3int16", Types.Vector3int16)
        setGlobal("Vector2int16", Types.Vector2int16)
        setGlobal("Axes", Types.Axes)
        setGlobal("Faces", Types.Faces)
        setGlobal("PhysicalProperties", Types.PhysicalProperties)
        setGlobal("BrickColor", BrickColor)
        setGlobal("TweenInfo", TweenInfo)
        setGlobal("Random", Random)
        setGlobal("DateTime", Types.DateTime)
        setGlobal("Enum", Enum)
        setGlobal("Font", Types.Font)
        setGlobal("Path2D", Path2D.classic)
        setGlobal("vector", Types.vector)
        
        
        
        setGlobal("_G", GENV)
        setGlobal("shared", {})
        setGlobal("script", Instances.newInstance("Script", { Name = "Script" }))
        setGlobal("_VERSION", "Luau")

        setGlobal("print", hookedPrint)
        setGlobal("warn", hookedWarn)

        
        
        local function newControlPoint(position, leftTangent, rightTangent)
            local mt = getmetatable(position)
            if type(mt) ~= "table" or mt.__type ~= "UDim2" then
                error("invalid argument #1 to 'new' (UDim2 expected)", 2)
            end
            local cp = Instances.newInstance("Path2DControlPoint")
            if position then cp.__props.Position = position end
            if leftTangent then cp.__props.LeftTangent = leftTangent end
            if rightTangent then cp.__props.RightTangent = rightTangent end
            return cp
        end

        setGlobal("Path2DControlPoint", setmetatable({
            new = newControlPoint,
        }, {
            __call = function(_, ...) return newControlPoint(...) end,
        }))

        setGlobal("iscclosure", function(f)
            if type(f) ~= "function" then return true end
            return nativeInfo(f) ~= nil
        end)
        setGlobal("islclosure", function(f)
            if type(f) ~= "function" then return false end
            return nativeInfo(f) == nil
        end)
        setGlobal("getgenv", function() return ENV end)
        setGlobal("setgenv", function(t, v) ENV[t] = v end)
        setGlobal("getcallingscript", function()
            for level = 2, 32 do
                local fn = debug.info(level, "f")
                if not fn then break end
                local env = getfenv(fn)
                if SANDBOX_ENVS[env] then return rawget(env, "script") or G.script end
            end
            return G.script
        end)
        setGlobal("getnamecallmethod", function() return Instances.getNameCallMethod() end)
        setGlobal("gethookmetamethod", function() return nil end)
        setGlobal("hookmetamethod", hookMethod)
        setGlobal("hookfunction", hookMethod)
        setGlobal("isfunctionhooked", function(fn)
            if type(fn) ~= "function" then error("invalid argument #1 to 'isfunctionhooked' (function expected)", 2) end
            if HOOKED_FUNCTIONS[fn] or Instances.isMethodHooked(fn) then return true end
            return nativeGuestHook and isUserFunction(fn) and nativeGuestHook(fn, nil, "is-hooked") or false
        end, true)
        setGlobal("restorefunction", function(fn)
            if type(fn) ~= "function" then error("invalid argument #1 to 'restorefunction' (function expected)", 2) end
            if not nativeGuestHook or not isUserFunction(fn) then error("restorefunction: guest Lua closure expected", 2) end
            local previous = nativeGuestHook(fn, false)
            HOOKED_FUNCTIONS[fn] = nil
            return previous
        end, true)
        setGlobal("ishooked", G.isfunctionhooked, true)
        setGlobal("request", function(options)
            if type(options) ~= "table" then error("request options must be a table", 2) end
            local method = options.Method or "GET"
            if type(method) ~= "string" or method:upper() ~= "GET" then
                error("the offline logger only resolves HTTP GET requests", 2)
            end
            if options.Body ~= nil or options.Headers ~= nil or options.Cookies ~= nil then
                error("custom request bodies, headers and cookies are not supported by the offline logger", 2)
            end
            Trace.call("global", "request", table.pack(options))
            if Dumper and Dumper.active then Trace.replay("request(" .. Dumper.serialize(options) .. ")") end
            local body = World.httpGet(options.Url, true)
            return { Success = true, StatusCode = 200, StatusMessage = "OK", Headers = {}, Cookies = {}, Body = body }
        end, true)
        setGlobal("http_request", G.request, true)
        setGlobal("checkcclosure", function(f) return f end)
        setGlobal("newcclosure", function(f, name)
            if type(f) ~= "function" then error("invalid argument #1 to 'newcclosure' (function expected)", 2) end
            CLOSURE_NAMES[f] = name
            return f
        end)
        setGlobal("setreadonly", function(tbl, state)
            if state == nil then state = true end
            if type(tbl) ~= "table" or type(state) ~= "boolean" then error("invalid arguments to 'setreadonly'", 2) end
            if table.isfrozen(tbl) and not state then
                if not debug.setreadonly then error("cannot unfreeze tables in this Luau build", 2) end
                debug.setreadonly(tbl, false)
            end
            READONLY[tbl] = state or nil
            return tbl
        end)
        setGlobal("isreadonly", function(tbl)
            if type(tbl) ~= "table" then return false end
            return table.isfrozen(tbl) or READONLY[tbl] == true or tbl == G.string or tbl == G.table or tbl == G.math
                or tbl == G.task or tbl == G.buffer
        end)
        local instanceMetatable = {}
        local function checkInstance(value)
            if not Instances.isInstance(value) then error("Instance expected", 3) end
        end
        instanceMetatable.__index = function(self, key)
            checkInstance(self)
            
            if type(key) ~= "string" or key:sub(1, 2) == "__" then error("invalid Instance member", 2) end
            return Instances.InstanceMT.__index(self, key)
        end
        instanceMetatable.__newindex = function(self, key, value)
            checkInstance(self)
            if type(key) ~= "string" or key:sub(1, 2) == "__" then error("invalid Instance member", 2) end
            return Instances.InstanceMT.__newindex(self, key, value)
        end
        instanceMetatable.__namecall = function(self, ...)
            checkInstance(self)
            return Instances.plainDispatch(self, "__namecall", ...)
        end
        for key, fn in pairs(instanceMetatable) do
            local info = registerNative(fn, key, false)
            info.nparams, info.isvararg = 0, true
        end
        table.freeze(instanceMetatable)
        setGlobal("getrawmetatable", function(o)
            if Instances.isInstance(o) then
                return instanceMetatable
            end
            return getmetatable(o) or {}
        end)
        setGlobal("setrawmetatable", function(o, mt) return setmetatable(o, mt) end)
        setGlobal("getconnections", function(signal)
            local out = {}
            local owner, eventName = Instances.signalInfo(signal)
            for index, conn in ipairs(Instances.connections(signal)) do
                local disconnect = function() conn:Disconnect() end
                local view
                local function arguments(...)
                    local args = table.pack(...)
                    if args[1] == view then return table.pack(table.unpack(args, 2, args.n)) end
                    return args
                end
                local methods = {
                    Disconnect = disconnect,
                    Disable = function()
                        Instances.enableConnection(conn, false)
                        if Dumper then Dumper.onConnectionAction(view, "Disable") end
                    end,
                    Enable = function()
                        Instances.enableConnection(conn, true)
                        if Dumper then Dumper.onConnectionAction(view, "Enable") end
                    end,
                    Fire = function(...)
                        local args = arguments(...)
                        if Dumper then Dumper.onConnectionAction(view, "Fire", args) end
                        Instances.invokeConnection(conn, table.unpack(args, 1, args.n))
                    end,
                    Defer = function(...)
                        local args = arguments(...)
                        local info = Instances.connectionInfo(conn)
                        if info.connected then G.task.defer(info.callback, table.unpack(args, 1, args.n)) end
                    end,
                }
                view = setmetatable({}, {
                    __index = function(_, key)
                        if methods[key] then return methods[key] end
                        local info = Instances.connectionInfo(conn)
                        if key == "Connected" then return info.connected end
                        if key == "Enabled" then return info.enabled end
                        if key == "Function" then return info.callback end
                        if key == "Thread" then return info.thread end
                        if key == "LuaConnection" then return true end
                        if key == "ForeignState" then return false end
                        return nil
                    end,
                    __newindex = function() error("ConnectionObject is read only", 2) end,
                })
                if Dumper then Dumper.onConnectionView(view, owner, eventName, index) end
                out[#out + 1] = Types.registerValue(table.freeze(view), "ConnectionObject")
            end
            return out
        end)
        setGlobal("firesignal", function(signal, ...)
            Trace.call("global", "firesignal", table.pack(signal, ...))
            local owner, eventName = Instances.signalInfo(signal)
            if Dumper then Dumper.onFireSignal(owner, eventName, table.pack(...)) end
            return Instances.fireSignal(signal, ...)
        end)
        local runningScript = G.script
        setGlobal("getscripts", function()
            local out = {}
            for i = 1, 24 do out[i] = i == 1 and runningScript or Instances.newInstance("LocalScript", { Name = "Script" .. i }) end
            return out
        end)
        setGlobal("getrunningscripts", function() return { runningScript } end)
        setGlobal("getsenv", function(scriptValue)
            scriptValue = Instances.resolve(scriptValue) or scriptValue
            if scriptValue == nil then error("invalid argument #1 to 'getsenv' (Instance expected, got nil)", 2) end
            if type(scriptValue) ~= "table" or not rawget(scriptValue, "__class") then
                error("invalid argument #1 to 'getsenv' (Instance expected)", 2)
            end
            local class = rawget(scriptValue, "__class")
            if class ~= "Script" and class ~= "LocalScript" and class ~= "ModuleScript" then
                error("invalid argument #1 to 'getsenv' (ModuleScript/LocalScript/Script expected, got Instance)", 2)
            end
            local existing = Modules and Modules.environment(scriptValue)
            if existing then return existing end
            local result = { _G = GENV, shared = G.shared, script = scriptValue }
            local mt = { __metatable = "The metatable is locked" }
            RAW_METATABLES[result] = mt
            return setmetatable(result, mt)
        end)
        setGlobal("getloadedmodules", function() return Modules and Modules.loaded() or {} end)
        for i = 1, 67 do REGISTRY[i] = i end
        REGISTRY.BrickColor = {}
        setGlobal("getreg", function() return REGISTRY end)
        setGlobal("getgc", function(includeTables)
            local out = {}
            for _, value in ipairs(GC_FUNCTIONS) do out[#out + 1] = value end
            if includeTables == true then
                for _, value in ipairs(GC_TABLES) do out[#out + 1] = value end
            end
            return out
        end)
        setGlobal("__filtergc_register", function(name, value)
            if type(value) == "function" then
                if not GC_FUNCTION_SET[value] then
                    GC_FUNCTION_SET[value] = true
                    GC_FUNCTIONS[#GC_FUNCTIONS + 1] = value
                end
                if name then CLOSURE_NAMES[value] = name end
            elseif type(value) == "table" then
                if not GC_TABLE_SET[value] then
                    GC_TABLE_SET[value] = true
                    GC_TABLES[#GC_TABLES + 1] = value
                end
            end
            return value
        end)
        setGlobal("getfunctionhash", function(fn)
            if type(fn) ~= "function" then error("function expected", 2) end
            local hash = FUNCTION_HASHES[fn]
            if not hash then hash = "fn:" .. tostring(fn); FUNCTION_HASHES[fn] = hash; HASH_FUNCTIONS[hash] = fn end
            return hash
        end)
        setGlobal("filtergc", function(kind, filter, firstOnly)
            filter = filter or {}
            local matches = {}
            if kind == "function" then
                for i = #GC_FUNCTIONS, 1, -1 do
                    local fn = GC_FUNCTIONS[i]
                    local ok = true
                    if filter.Hash and G.getfunctionhash(fn) ~= filter.Hash then ok = false end
                    if filter.Name and CLOSURE_NAMES[fn] ~= filter.Name then ok = false end
                    if ok then
                        matches[#matches + 1] = fn
                        if firstOnly == true then return fn end
                    end
                end
                return firstOnly == true and nil or matches
            end
            if kind == "table" then
                for i = #GC_TABLES, 1, -1 do
                    local tbl = GC_TABLES[i]
                    local ok = true
                    if filter.Metatable and getmetatable(tbl) ~= filter.Metatable then ok = false end
                    if ok and filter.Keys then
                        for _, key in pairs(filter.Keys) do
                            if rawget(tbl, key) == nil then ok = false break end
                        end
                    end
                    if ok then
                        matches[#matches + 1] = tbl
                        if firstOnly == true then return tbl end
                    end
                end
                return firstOnly == true and nil or matches
            end
            return firstOnly == true and nil or matches
        end)
        setGlobal("clonefunction", function(fn) return function(...) return fn(...) end end)
        setGlobal("cloneref", function(inst) return Instances.cloneRef(inst) end)
        setGlobal("compareinstances", function(a, b) return Instances.same(a, b) end)
        setGlobal("cache", {
            invalidate = Instances.cacheInvalidate,
            iscached = Instances.cacheIsCached,
            replace = Instances.cacheReplace,
        })
        setGlobal("getinstances", function() return Instances.all() end)
        setGlobal("getnilinstances", function() return Instances.nilInstances() end)
        setGlobal("getthreadidentity", threadIdentity)
        setGlobal("setthreadidentity", function(value)
            if type(value) ~= "number" then error("invalid argument #1 to 'setthreadidentity' (number expected)", 2) end
            if value ~= value or math.abs(value) == math.huge or value % 1 ~= 0 or value < 0 or value > 12 then
                error("setthreadidentity: integer identity from 0 to 12 expected", 2)
            end
            THREAD_IDENTITIES[coroutine.running()] = value
        end)
        setGlobal("getproperties", function(inst)
            local props = {}
            if type(inst) == "table" and rawget(inst, "__props") then for key, value in pairs(rawget(inst, "__props")) do props[key] = value end end
            return props
        end)
        setGlobal("queue_on_teleport", function() end)
        setGlobal("setclipboard", function() end)
        setGlobal("identifyexecutor", function() return "Potassium" end)
        setGlobal("getexecutorname", function() return "Potassium" end)

        
        local nativeType = type
        setGlobal("tostring", function(value)
            if nativeType(value) == "table" and getmetatable(value) == nil then
                local id = TABLE_IDS[value]
                if not id then NEXT_TABLE_ID += 0x101; id = NEXT_TABLE_ID; TABLE_IDS[value] = id end
                return ("table: 0x%08x"):format(id)
            end
            return tostring(value)
        end)
        setGlobal("type", function(v)
            local valueType = Instances.valueType(v)
            if valueType then
                return "userdata"
            end
            if Types.valueType(v) == "ConnectionObject" then return "userdata" end
            return nativeType(v)
        end)
        setGlobal("typeof", function(v)
            if nativeType(v) == "vector" then return "Vector3" end
            local valueType = Types.valueType(v)
            if valueType then return valueType end
            valueType = Instances.valueType(v)
            if valueType then return valueType end
            return nativeType(v)
        end)
        setGlobal("isexecutorclosure", function(fn)
            if type(fn) ~= "function" then error("function expected", 2) end
            local info = nativeInfo(fn)
            return info == nil or info.executor
        end)
        setGlobal("version", function() return "0.690.0.6900000" end)
        setGlobal("settings", function() return { Rendering = { QualityLevel = Enum.QualityLevel.Level10 } } end)
        local sharedTableMeta = { __type = "SharedTable" }
        setGlobal("SharedTable", {
            new = function(initial)
                if initial ~= nil and type(initial) ~= "table" then error("table expected", 2) end
                return Types.registerValue(setmetatable(table.clone(initial or {}), sharedTableMeta), "SharedTable")
            end,
            cloneAndFreeze = function(value, deep)
                local function clone(input)
                    if type(input) ~= "table" then return input end
                    local out = Types.registerValue(setmetatable({}, sharedTableMeta), "SharedTable")
                    for key, item in pairs(input) do out[clone(key)] = clone(item) end
                    if deep then
                        for _, item in pairs(out) do if type(item) == "table" and not table.isfrozen(item) then table.freeze(item) end end
                    end
                    table.freeze(out)
                    return out
                end
                return clone(value)
            end,
        })
        installDrawing()
        setGlobal("DrawingImmediate", {
            GetPaint = function()
                return { Connect = function(_, fn)
                    return Types.registerValue({ Disconnect = function() end }, "ConnectionObject")
                end }
            end,
            Text = function() return true end,
        })
        Instances.setCapabilityGuards(function(inst, key)
            local class = rawget(inst, "__class")
            if class == "Workspace" and key == "GetNumParts" then
                return true, nil, "GetNumParts is not a valid member of Workspace"
            end
            if threadIdentity() == 0 and class == "Player" and key == "UniqueId" then
                return true, nil, "The current thread cannot read 'UniqueId' (lacking capability RobloxScript)"
            end
            if threadIdentity() == 0 and (class == "Script" or class == "LocalScript" or class == "ModuleScript") and key == "Source" then
                return true, nil, "The current thread cannot read 'Source' (lacking capability PluginOrOpenCloud)"
            end
            return false
        end, function(inst, key)
            local class = rawget(inst, "__class")
            if threadIdentity() == 0 and class == "Player" and key == "UserId" then
                return true, "The current thread cannot set 'Player's ID' (lacking capability WritePlayer)"
            end
            if threadIdentity() == 0 and class == "Player" and key == "Name" then
                return true, "The current thread cannot set 'Player's name' (lacking capability WritePlayer)"
            end
            if threadIdentity() == 0 and (class == "Script" or class == "LocalScript" or class == "ModuleScript") and key == "Source" then
                return true, "The current thread cannot write 'Source' (lacking capability PluginOrOpenCloud)"
            end
            return false
        end)

        
        for _, name in ipairs({ "Vector2", "Vector3", "CFrame", "Color3", "UDim", "UDim2",
            "Rect", "Region3", "Ray", "NumberRange", "NumberSequence", "BrickColor",
            "TweenInfo", "Random", "DateTime" }) do
            setGlobal(name, wrapGlobal(name, G[name]))
        end
        for _, name in ipairs({ "Instance", "Vector2", "Vector3", "CFrame", "Color3", "UDim", "UDim2",
            "Rect", "Region3", "Region3int16", "Ray", "NumberRange", "NumberSequence", "NumberSequenceKeypoint",
            "ColorSequence", "ColorSequenceKeypoint", "Vector2int16", "Vector3int16", "Axes", "Faces",
            "PhysicalProperties", "BrickColor", "TweenInfo", "Random", "DateTime", "Font", "Path2DControlPoint" }) do
            registerLibrary(rawget(G, name))
            for _, fn in pairs(rawget(G, name) or {}) do
                if type(fn) == "function" then
                    local info = NATIVE_FUNCTIONS[fn]
                    info.nparams, info.isvararg = 0, true
                end
            end
        end
        for typeName, methods in pairs({ Random = Types.randomMethods, DateTime = Types.dateMethods }) do
            for key, value in pairs(methods) do
                if type(value) == "function" then registerNative(value, key, false) end
            end
        end

        
        
        
        
        
        local bitLib = {}
        for k, v in pairs(bit32) do bitLib[k] = v end
        setGlobal("bit32", bitLib)
        
        
        
        
        
        
        local function signed32(value)
            value = value % 0x100000000
            if value >= 0x80000000 then return value - 0x100000000 end
            return value
        end
        local bitCompat = {}
        for k, v in pairs(G.bit32) do bitCompat[k] = v end
        for _, name in ipairs({ "band", "bor", "bxor", "bnot", "lshift", "rshift", "arshift", "lrotate", "rrotate" }) do
            local fn = G.bit32[name]
            if type(fn) == "function" then
                bitCompat[name] = function(...) return signed32(fn(...)) end
            end
        end
        bitCompat.rol = bitCompat.lrotate
        bitCompat.ror = bitCompat.rrotate
        bitCompat.tobit = signed32
        setGlobal("bit", bitCompat)
        setGlobal("jit", {
            off = function() return true end,
            on = function() return true end,
            flush = function() return true end,
            status = function() return false end,
            version = "LuaJIT 2.1.0",
        })

        
        
        setGlobal("buffer", table.clone(buffer))

        for _, name in ipairs({
            "iscclosure", "islclosure", "getgenv", "setgenv", "getcallingscript", "restorefunction",
            "getnamecallmethod", "gethookmetamethod", "hookmetamethod", "hookfunction", "isfunctionhooked",
            "checkcclosure", "newcclosure", "setreadonly", "isreadonly", "getrawmetatable",
            "setrawmetatable", "getconnections", "firesignal", "getscripts", "getrunningscripts",
            "getsenv", "getloadedmodules", "getreg", "getgc", "getfunctionhash", "filtergc",
            "clonefunction", "cloneref", "compareinstances", "getinstances", "getnilinstances",
            "getthreadidentity", "setthreadidentity", "getproperties", "queue_on_teleport",
            "setclipboard", "identifyexecutor", "getexecutorname", "isexecutorclosure",
        }) do
            registerNative(rawget(G, name), name, true)
        end
    end

    
    
    local function installStdlib()
        local wrappedTable = {}
        for k, v in pairs(table) do wrappedTable[k] = v end
        wrappedTable.freeze = function(tbl)
            table.freeze(tbl)
            READONLY[tbl] = true
            return tbl
        end
        wrappedTable.isfrozen = function(tbl) return table.isfrozen(tbl) or READONLY[tbl] == true end
        local function clearCaughtErrorOrigin(results)
            local value = not results[1] and results[2]
            if type(value) == "table" or type(value) == "userdata" then ERROR_ORIGINS[value] = nil end
        end
        local function observedPcall(...)
            local source, line = debug.info(2, "sl")
            Trace.protectedStart("pcall")
            local results = table.pack(pcall(...))
            clearCaughtErrorOrigin(results)
            Trace.protectedEnd("pcall", results, source, line)
            return table.unpack(results, 1, results.n)
        end
        local function observedXpcall(...)
            local source, line = debug.info(2, "sl")
            Trace.protectedStart("xpcall")
            
            
            local results = table.pack(xpcall(...))
            clearCaughtErrorOrigin(results)
            Trace.protectedEnd("xpcall", results, source, line)
            return table.unpack(results, 1, results.n)
        end
        local guestStackFrame
        local function observedError(message, level)
            local messageType = type(message)
            if messageType == "table" or messageType == "userdata" then
                local ok, stack = pcall(debug.traceback, "", 2)
                if ok and type(stack) == "string" then
                    local frames, co = {}, coroutine.running()
                    if guestStackFrame and nativeStack then
                        for frameLevel = 1, 8 do
                            local fn, occurrence = guestStackFrame(frameLevel)
                            if not fn then break end
                            local _, line, name = debug.info(fn, "sln")
                            local frame = { level = frameLevel,
                                name = type(name) == "string" and name ~= "" and name or "<anonymous>" }
                            if type(line) == "number" then frame.line = line end
                            local registersOk, registers = pcall(nativeStack, co, fn, occurrence)
                            if registersOk and type(registers) == "table" then
                                local count = #registers
                                frame.registerCount = count
                                frame.registersTruncated = count > 24
                                frame.registers = {}
                                for index = 1, math.min(count, 24) do
                                    local value, kind = registers[index], type(registers[index])
                                    local slot = { index = index, type = kind }
                                    if kind == "number" and value == value and math.abs(value) < math.huge then
                                        slot.value = value
                                    elseif kind == "boolean" then
                                        slot.value = value
                                    elseif kind == "string" then
                                        slot.bytes = #value
                                    elseif kind == "table" then
                                        local mt = getmetatable(value)
                                        if type(mt) == "table" then slot.valueType = rawget(mt, "__type") end
                                        slot.instanceClass = rawget(value, "__class")
                                    end
                                    frame.registers[#frame.registers + 1] = slot
                                end
                            end
                            frames[#frames + 1] = frame
                        end
                    end
                    ERROR_ORIGINS[message] = { traceback = stack, guestFrames = frames }
                end
            end
            if level == nil then return error(message, 2) end
            if type(level) == "number" and level > 0 then return error(message, level + 1) end
            return error(message, level)
        end
        OBSERVER_FRAMES[observedPcall], OBSERVER_FRAMES[observedXpcall], OBSERVER_FRAMES[observedError] = true, true, true
        
        
        registerNative(pcall, "pcall", false)
        registerNative(xpcall, "xpcall", false)
        registerNative(observedPcall, "pcall", false)
        registerNative(observedXpcall, "xpcall", false)
        local coroutineLib = table.clone(coroutine)
        coroutineLib.create = function(fn)
            local co = coroutine.create(fn)
            MEMORY_CATEGORIES[co] = MEMORY_CATEGORIES[coroutine.running()] or defaultMemoryCategory()
            THREAD_IDENTITIES[co] = threadIdentity()
            return co
        end
        coroutineLib.wrap = function(fn)
            if type(fn) ~= "function" then error("function expected", 2) end
            local category = MEMORY_CATEGORIES[coroutine.running()] or defaultMemoryCategory()
            local identity = threadIdentity()
            local entry = function(...)
                MEMORY_CATEGORIES[coroutine.running()] = category
                THREAD_IDENTITIES[coroutine.running()] = identity
                return fn(...)
            end
            OBSERVER_FRAMES[entry] = true
            return coroutine.wrap(entry)
        end
        guestStackFrame = function(level)
            local visible, occurrences = 0, {}
            for physical = 2, 256 do
                local fn = debug.info(physical, "f")
                if not fn then break end
                if isUserFunction(fn) then
                    visible += 1
                    occurrences[fn] = (occurrences[fn] or 0) + 1
                    if visible == level then return fn, occurrences[fn] end
                elseif not OBSERVER_FRAMES[fn] and not nativeInfo(fn) then
                    break
                end
            end
            return nil
        end
        local env = {
            string = string,
            table = wrappedTable,
            math = math,
            coroutine = coroutineLib,
            utf8 = Types.utf8 or utf8, bit32 = G.bit32,
            buffer = G.buffer,
            os = {
                time = function() return BASE_TIME + math.floor(CLOCK) end,
                clock = now,
                date = function(fmt) return os.date(fmt, BASE_TIME + math.floor(CLOCK)) end,
                difftime = os.difftime,
            },
            debug = {
                traceback = function(message, level, threadLevel)
                    local thread
                    if type(message) == "thread" then thread, message, level = message, level, threadLevel end
                    if message ~= nil and type(message) ~= "string" then error("string expected", 2) end
                    level = level or 1
                    if type(level) ~= "number" or level < 0 or level % 1 ~= 0 then error("invalid stack level", 2) end
                    local lines, visible = {}, 0
                    if message ~= nil then lines[1] = message end
                    for physical = thread and 1 or 2, 256 do
                        local fn
                        if thread then fn = debug.info(thread, physical, "f")
                        else fn = debug.info(physical, "f") end
                        if not fn then break end
                        if not OBSERVER_FRAMES[fn] then
                            local user, info = isUserFunction(fn), nativeInfo(fn)
                            if not user and not info then break end
                            visible += 1
                            if visible >= level then
                                local source, line, name
                                if thread then source, line, name = debug.info(thread, physical, "sln")
                                else source, line, name = debug.info(physical, "sln") end
                                if info then source, line, name = "[C]", -1, info.name end
                                lines[#lines + 1] = source .. (line >= 0 and (":" .. line) or "") .. (name ~= "" and (" function " .. name) or "")
                            end
                        end
                    end
                    return table.concat(lines, "\n")
                end,
                info = function(target, options, threadOptions)
                    local thread
                    if type(target) == "thread" then
                        thread, target, options = target, options, threadOptions
                        if type(target) ~= "number" then error("invalid stack level", 2) end
                    end
                    debug.info(sandboxDebugInfo, options)
                    if type(target) == "number" then
                        if target < 0 or target % 1 ~= 0 then error("invalid stack level", 2) end
                        if target == 0 then target = sandboxDebugInfo
                        else
                            local visible, found = 0, false
                            
                            
                            
                            
                            
                            for physical = thread and 1 or 2, 256 do
                                local fn
                                if thread then fn = debug.info(thread, physical, "f")
                                else fn = debug.info(physical, "f") end
                                if not fn then break end
                                if not OBSERVER_FRAMES[fn] then
                                    local user, info = isUserFunction(fn), nativeInfo(fn)
                                    if not user and not info then break end
                                    visible += 1
                                    if visible == target then
                                        if user then
                                            if thread then return debug.info(thread, physical, options) end
                                            return debug.info(physical, options)
                                        end
                                        target, found = fn, true
                                        break
                                    end
                                end
                            end
                            if not found then return end
                        end
                    end
                    
                    local values = table.pack(debug.info(target, options))
                    local info = type(target) == "function" and nativeInfo(target)
                    if info then
                        local out = { n = 0 }
                        local function add(value) out.n += 1; out[out.n] = value end
                        for i = 1, #options do
                            local flag = options:sub(i, i)
                            if flag == "s" then add("[C]")
                            elseif flag == "l" then add(-1)
                            elseif flag == "n" then add(CLOSURE_NAMES[target] or info.name)
                            elseif flag == "f" then add(target)
                            elseif flag == "a" then add(info.nparams); add(info.isvararg) end
                        end
                        return table.unpack(out, 1, out.n)
                    end
                    return table.unpack(values, 1, values.n)
                end,
                getinfo = function(target)
                    local fn, currentline
                    if type(target) == "function" then
                        fn, currentline = target, -1
                    else
                        local level = target == nil and 1 or target
                        if type(level) ~= "number" or level < 0 or level % 1 ~= 0 then error("invalid stack level", 2) end
                        if level == 0 then fn, currentline = G.debug.getinfo, -1
                        else
                            local visible = 0
                            for physical = 2, 256 do
                                local candidate = debug.info(physical, "f")
                                if not candidate then break end
                                if not OBSERVER_FRAMES[candidate] then
                                    if not isUserFunction(candidate) and not nativeInfo(candidate) then break end
                                    visible += 1
                                    if visible == level then
                                        fn, currentline = candidate, debug.info(physical, "l")
                                        break
                                    end
                                end
                            end
                            if not fn then return nil end
                        end
                    end
                    local info = nativeInfo(fn)
                    local source, linedefined, name = debug.info(fn, "sln")
                    local nparams, isvararg = debug.info(fn, "a")
                    return {
                        name = CLOSURE_NAMES[fn] or (info and info.name) or name,
                        func = fn, what = info and "C" or "Lua",
                        currentline = info and -1 or currentline,
                        linedefined = info and -1 or linedefined,
                        nparams = info and info.nparams or nparams,
                        isvararg = info and info.isvararg or isvararg,
                        nups = info and 0 or nil,
                        source = info and "=[C]" or ("=" .. source),
                        short_src = info and "[C]" or source,
                    }
                end,
                getupvalue = function(fn, index)
                    if type(fn) ~= "function" or type(index) ~= "number" or index < 1 or index % 1 ~= 0 then
                        error("function and positive upvalue index expected", 2)
                    end
                    if nativeInfo(fn) or not nativeReflect or not isUserFunction(fn) then return nil end
                    return nativeReflect(fn, "upvalue", index)
                end,
                getupvalues = function(fn)
                    if type(fn) ~= "function" then error("function expected", 2) end
                    if nativeInfo(fn) or not nativeReflect or not isUserFunction(fn) then return {} end
                    return nativeReflect(fn, "upvalues")
                end,
                setupvalue = function(fn, index, value)
                    if type(fn) ~= "function" or type(index) ~= "number" or index < 1 or index % 1 ~= 0 then
                        error("function and positive upvalue index expected", 2)
                    end
                    if nativeInfo(fn) or not nativeReflect or not isUserFunction(fn) then error("guest Lua closure expected", 2) end
                    nativeReflect(fn, "setupvalue", index, value)
                    return true
                end,
                getconstants = function(fn)
                    if type(fn) ~= "function" then error("function expected", 2) end
                    if nativeInfo(fn) or not nativeReflect or not isUserFunction(fn) then return {} end
                    return nativeReflect(fn, "constants")
                end,
                getconstant = function(fn, index)
                    if type(fn) ~= "function" or type(index) ~= "number" or index < 1 or index % 1 ~= 0 then
                        error("function and positive constant index expected", 2)
                    end
                    if nativeInfo(fn) or not nativeReflect or not isUserFunction(fn) then return nil end
                    return nativeReflect(fn, "constant", index)
                end,
                setconstant = function(fn, index, value)
                    if type(fn) ~= "function" or type(index) ~= "number" or index < 1 or index % 1 ~= 0 then
                        error("function and positive constant index expected", 2)
                    end
                    if nativeInfo(fn) or not nativeReflect or not isUserFunction(fn) then error("guest Lua closure expected", 2) end
                    nativeReflect(fn, "setconstant", index, value)
                    return true
                end,
                getprotos = function(fn)
                    if type(fn) ~= "function" then error("function expected", 2) end
                    if nativeInfo(fn) or not nativeReflect or not isUserFunction(fn) then return {} end
                    return nativeReflect(fn, "protos")
                end,
                getproto = function(fn, index, activated)
                    if type(fn) ~= "function" or type(index) ~= "number" or index < 1 or index % 1 ~= 0
                        or (activated ~= nil and type(activated) ~= "boolean") then
                        error("function, positive prototype index, and optional boolean expected", 2)
                    end
                    if activated then return nil end
                    if nativeInfo(fn) or not nativeReflect or not isUserFunction(fn) then return nil end
                    return nativeReflect(fn, "proto", index)
                end,
                getstack = function(level, index)
                    if type(level) ~= "number" or level < 1 or level % 1 ~= 0
                        or (index ~= nil and (type(index) ~= "number" or index < 1 or index % 1 ~= 0)) then
                        error("positive stack level and optional positive stack index expected", 2)
                    end
                    if not nativeStack then return nil end
                    local fn, occurrence = guestStackFrame(level)
                    if not fn then return nil end
                    return nativeStack(coroutine.running(), fn, occurrence, index)
                end,
                setstack = function(level, index, value)
                    if type(level) ~= "number" or level < 1 or level % 1 ~= 0
                        or type(index) ~= "number" or index < 1 or index % 1 ~= 0 then
                        error("positive stack level and index expected", 2)
                    end
                    if not nativeStack then error("guest stack reflection unavailable", 2) end
                    local fn, occurrence = guestStackFrame(level)
                    if not fn then error("guest stack frame expected", 2) end
                    nativeStack(coroutine.running(), fn, occurrence, index, value, true)
                end,
                getregistry = function() return REGISTRY end,
                getmetatable = function(value)
                    if value == ENV then return nil end
                    if RAW_METATABLES[value] then return RAW_METATABLES[value] end
                    if debug.getmetatable then return debug.getmetatable(value) end
                    return getmetatable(value)
                end,
                profilebegin = function() end,
                profileend = function() end,
                setmemorycategory = function(category)
                    if type(category) ~= "string" then error("string expected", 2) end
                    local co = coroutine.running()
                    local previous = MEMORY_CATEGORIES[co] or defaultMemoryCategory()
                    MEMORY_CATEGORIES[co] = category
                    return previous
                end,
                getmemorycategory = function()
                    local co = coroutine.running()
                    return MEMORY_CATEGORIES[co] or defaultMemoryCategory()
                end,
                resetmemorycategory = function()
                    local co = coroutine.running()
                    MEMORY_CATEGORIES[co] = false
                end,
                getreadonly = debug.getreadonly,
                setreadonly = debug.setreadonly,
            },
            type = G.type or type,
            pairs = pairs,
            ipairs = ipairs,
            next = next,
            select = select,
            rawget = rawget,
            rawset = function(...)
                local tbl = ...
                if READONLY[tbl] then error("attempt to modify a readonly table", 2) end
                return rawset(...)
            end,
            rawequal = rawequal,
            rawlen = rawlen,
            setmetatable = setmetatable,
            getmetatable = function(value)
                if value == ENV then return nil end
                if Instances.valueType(value) then return "The metatable is locked" end
                if Types.valueType(value) == "Random" then return "Random" end
                return getmetatable(value)
            end,
            tostring = G.tostring or tostring,
            tonumber = tonumber,
            error = observedError,
            assert = assert,
            pcall = Config.observeProtectedCalls == false and pcall or observedPcall,
            ypcall = Config.observeProtectedCalls == false and pcall or observedPcall,
            xpcall = Config.observeProtectedCalls == false and xpcall or observedXpcall,
            gcinfo = gcinfo,
            newproxy = newproxy,
            unpack = unpack or table.unpack,
            print = hookedPrint,
            warn = hookedWarn,
        }
        sandboxDebugInfo = env.debug.info
        for k, v in pairs(env) do setGlobal(k, v) end
        
        setGlobal("table", wrappedTable)
        for _, name in ipairs({ "string", "table", "math", "coroutine", "utf8", "bit32", "bit", "buffer", "os", "debug", "vector" }) do
            registerLibrary(rawget(G, name))
        end
    end

    
    
    
    local function installLoader()
        local stackInfo = sandboxDebugInfo
        local function chunkFrom(src, name, origin)
            if type(src) ~= "string" then error("invalid argument #1 to 'loadstring' (string expected)", 3) end
            local verdict, h, kw = Analysis.classify(src, Config.entropyThreshold)
            local fromHttpResponse = false
            for _, body in pairs(Config.httpMap or {}) do
                if src == body then fromHttpResponse = true; break end
            end
            local compilerSource = src:sub(1, 3) == "\239\187\191" and src:sub(4) or src
            local chunk, loadErr = loadstring(compilerSource, name)
            Trace.payload({
                name = name or "loadstring",
                origin = origin or "loadstring",
                bytes = #src,
                compilerBytes = #compilerSource,
                normalization = compilerSource ~= src and "utf8-bom" or nil,
                entropy = h,
                keywords = kw,
                verdict = verdict,
                fromHttpResponse = fromHttpResponse,
                preview = Analysis.preview(src, Config.previewChars),
                source = Config.capturePayloadSource and src or nil,
                compiled = chunk ~= nil,
                compileError = loadErr,
            })
            if chunk then setfenv(chunk, ENV) end
            if not chunk then return nil, loadErr or "invalid source" end
            return chunk
        end

        setGlobal("loadstring", function(src, name)
            return chunkFrom(src, name)
        end, true)
        setGlobal("load", function(src, name)
            if type(src) ~= "string" then return nil, "bad argument" end
            return chunkFrom(src, name)
        end, true)
        local files
        files, filesystemSummary = makeFilesystem(Trace, Dumper, Config, chunkFrom)
        for name, fn in pairs(files) do setGlobal(name, fn, true) end

        
        
        local threadEnvironments = setmetatable({}, { __mode = "k" })
        local function threadEnvironment()
            return threadEnvironments[coroutine.running()] or ENV
        end

        setGlobal("getfenv", function(levelOrFn)
            if levelOrFn == nil then levelOrFn = 1 end
            if type(levelOrFn) == "number" then
                if levelOrFn < 0 or levelOrFn % 1 ~= 0 then error("invalid stack level", 2) end
                if levelOrFn == 0 then return threadEnvironment() end
                levelOrFn = stackInfo(levelOrFn + 1, "f")
                if not levelOrFn then error("invalid stack level", 2) end
            end
            if type(levelOrFn) == "function" then
                if nativeInfo(levelOrFn) then return threadEnvironment() end
                local environment = getfenv(levelOrFn)
                return SANDBOX_ENVS[environment] and environment or ENV
            end
            error("function or level expected", 2)
        end, true)

        setGlobal("setfenv", function(fn, tbl)
            if type(tbl) ~= "table" then error("table expected", 2) end
            if type(fn) == "number" then
                if fn < 0 or fn % 1 ~= 0 then error("invalid stack level", 2) end
                if fn == 0 then
                    SANDBOX_ENVS[tbl] = true
                    threadEnvironments[coroutine.running()] = tbl
                    return
                end
                fn = stackInfo(fn + 1, "f")
                if not fn then error("invalid stack level", 2) end
            end
            if type(fn) ~= "function" then error("function expected", 2) end
            if nativeInfo(fn) then error("'setfenv' cannot change environment of given object", 2) end
            if not isUserFunction(fn) then error("cannot change a host function environment", 2) end
            SANDBOX_ENVS[tbl] = true
            setfenv(fn, tbl)
            return fn
        end, true)

        setGlobal("collectgarbage", function() return 0 end)
        setGlobal("newproxy", newproxy)
        local requireModule
        requireModule, Modules = makeModules(Instances, World, Trace, Config, ENV,
            function(env) SANDBOX_ENVS[env] = true end)
        setGlobal("require", requireModule)
    end

    
    
    
    
    local FRAME = 1 / 60
    local MAX_FRAMES = 200000
    local MAX_IDLE_DRAIN = 1
    local MAX_VIRTUAL_TIME = math.max(0, tonumber(Config.simulationSeconds) or 30)

    
    
    
    local CO_RESUME, CO_STATUS, CO_RUNNING, CO_CREATE, CO_YIELD =
        coroutine.resume, coroutine.status, coroutine.running, coroutine.create,
        coroutine.yield
    local Threads = {}      
    local MainCo = nil
    local taskStats = { created = 0, completed = 0, failed = 0, cancelled = 0, peakActive = 0 }
    local function newScheduled(co, api)
        local parentCo = CO_RUNNING()
        local parent = api ~= "main" and Trace.threadId(parentCo) or nil
        if MEMORY_CATEGORIES[co] == nil then
            MEMORY_CATEGORIES[co] = parentCo and MEMORY_CATEGORIES[parentCo] or defaultMemoryCategory()
        end
        if THREAD_IDENTITIES[co] == nil then THREAD_IDENTITIES[co] = threadIdentity() end
        local th = { co = co, api = api, parentThread = parent, scheduledAt = CLOCK }
        Threads[#Threads + 1] = th
        ByCo[co] = th
        taskStats.created += 1
        taskStats.peakActive = math.max(taskStats.peakActive,
            taskStats.created - taskStats.completed - taskStats.failed - taskStats.cancelled)
        Trace.task("scheduled", co, api, parent, CLOCK)
        return th
    end
    local function observeCompletion(co, results)
        Trace.callbackEnd(co, results)
        local th = ByCo[co]
        if th and not th.finished and (not results[1] or CO_STATUS(co) == "dead") then
            th.finished = true
            if results[1] then taskStats.completed += 1 else taskStats.failed += 1 end
        end
        if co == MainCo and results[1] and CO_STATUS(co) == "dead" then
            Trace.execution(results)
        end
    end
    ByCo = {}               
    local PENDING = {}      
    local Running = false
    local CO_CLOSE = coroutine.close
    local schedulerSteps, schedulerLimited = 0, false
    local function resumeScheduled(co, ...)
        if schedulerLimited then return false, "Scheduler work limit reached" end
        schedulerSteps += 1
        if schedulerSteps > Config.maxSchedulerSteps then
            schedulerLimited = true
            Trace.limit("scheduler-steps", Config.maxSchedulerSteps, CLOCK)
            return false, "Scheduler work limit reached"
        end
        return CO_RESUME(co, ...)
    end

    local FRAME_SIGNALS = { "PreRender", "RenderStepped", "PreAnimation", "PreSimulation", "Stepped", "PostSimulation", "Heartbeat" }
    local function needsFrame()
        if World.hasPendingWork and World.hasPendingWork() then return true end
        local signals = rawget(World.runService, "__signals")
        for _, name in ipairs(FRAME_SIGNALS) do
            local signal = signals and signals[name]
            if signal and Instances.signalHasWork(signal) then return true end
        end
        return false
    end
    local function fireHeartbeat(delta)
        if World.step then World.step(CLOCK) end
        local signals = rawget(World.runService, "__signals")
        for _, name in ipairs(FRAME_SIGNALS) do
            local signal = signals and signals[name]
            if signal then
                local ok, err
                if name == "Stepped" then ok, err = pcall(signal.Fire, signal, CLOCK, delta)
                else ok, err = pcall(signal.Fire, signal, delta) end
                if not ok then recordRuntimeError(name, err) end
            end
        end
    end

    
    Instances.setSuspendHandler(function(co, reason)
        local th = ByCo[co]
        if th then th.wakeAt = math.huge; th.ready = false; th.waitReason = reason or "signal" end
    end)
    Instances.setWakeHandler(function(co, args)
            local th = ByCo[co]
            if th and not th.dead then
                th.wakeAt = CLOCK
                th.ready = true
                th.waitReason = nil
                th.resumeArgs = args
            end
        end)

    
    local function runPending()
        if schedulerLimited then return end
        for _ = 1, 64 do
            local best, bestIdx = nil, nil
            for i, entry in ipairs(PENDING) do
                if entry.at <= CLOCK and (best == nil or entry.at < best.at) then
                    best, bestIdx = entry, i
                end
            end
            if not best then break end
            table.remove(PENDING, bestIdx)
            if not best.cancelled then
                local th = ByCo[best.co]
                if not th then
                    th = newScheduled(best.co, best.api)
                end
                th.wakeAt = math.huge
                th.ready = false
                th.queued = false
                if Dumper then Dumper.beginThread(best.co) end
                local resumed = table.pack(resumeScheduled(best.co, table.unpack(best.args, 1, best.args.n)))
                observeCompletion(best.co, resumed)
                if not resumed[1] then
                    recordRuntimeError(best.api or "task.delay", resumed[2], best.co)
                    th.dead = true
                elseif CO_STATUS(best.co) == "dead" then
                    th.dead = true
                end
            end
        end
    end

    
    local function runReady()
        for index = 1, #Threads do
            if schedulerLimited then break end
            local th = Threads[index]
            if not th.dead and th.ready then
                th.ready = false
                if CO_STATUS(th.co) == "dead" then
                    th.dead = true
                else
                    local args = th.resumeArgs or { n = 0 }
                    th.resumeArgs = nil
                    if Dumper then Dumper.beginThread(th.co) end
                    local results = table.pack(resumeScheduled(th.co, table.unpack(args, 1, args.n)))
                    observeCompletion(th.co, results)
                    if not results[1] then
                        recordRuntimeError("thread", results[2], th.co)
                        th.dead = true
                    end
                end
            end
        end
    end

    local function compactThreads()
        if #Threads < 128 then return end
        local alive = {}
        for _, entry in ipairs(Threads) do
            if not entry.dead and CO_STATUS(entry.co) ~= "dead" then alive[#alive + 1] = entry
            else ByCo[entry.co] = nil end
        end
        Threads = alive
    end

    local function checkThreadCapacity()
        if schedulerLimited then error("Scheduler work limit reached", 3) end
        if #Threads < 10000 then return end
        compactThreads()
        if #Threads >= 10000 then
            Trace.limit("threads", 10000, CLOCK)
            error("Scheduled thread limit reached", 3)
        end
    end

    local function installTask()
        local taskLib = {}
        Instances.setHandleWaitHandler(function(timeout)
            if timeout ~= nil then taskLib.wait(timeout)
            else
                Instances.suspendThread(CO_RUNNING(), "instance-handle")
                CO_YIELD()
            end
        end)
        Instances.setSignalHandler(function(name, fn, ...)
            checkThreadCapacity()
            local co = CO_CREATE(fn)
            if Dumper then Dumper.captureThread(co, fn) end
            local th = newScheduled(co, "signal " .. tostring(name))
            th.wakeAt, th.ready = math.huge, false
            if Dumper then Dumper.beginThread(co) end
            local results = table.pack(resumeScheduled(co, ...))
            observeCompletion(co, results)
            if not results[1] then recordRuntimeError("signal " .. tostring(name), results[2], co); th.dead = true end
        end)

        local function taskThread(fn, index, api)
            checkThreadCapacity()
            local kind = type(fn)
            if kind ~= "function" and kind ~= "thread" then
                error("invalid argument #" .. index .. " to '" .. api .. "' (function or thread expected)", 3)
            end
            local co = kind == "thread" and fn or CO_CREATE(fn)
            local status = CO_STATUS(co)
            if status == "dead" or (status ~= "suspended" and api == "spawn") then
                error("cannot schedule a " .. status .. " coroutine", 3)
            end
            return co
        end
        local function registerThread(co, api)
            
            
            Instances.clearSignalWait(co)
            for i = #PENDING, 1, -1 do
                if PENDING[i].co == co then table.remove(PENDING, i) end
            end
            local th = ByCo[co]
            if not th then
                th = newScheduled(co, api)
            else
                th.api, th.parentThread, th.scheduledAt = api, Trace.threadId(CO_RUNNING()), CLOCK
                Trace.task("rescheduled", co, api, th.parentThread, CLOCK)
            end
            th.wakeAt, th.ready, th.resumeArgs, th.dead = math.huge, false, nil, false
            th.waitReason = nil
            th.queued = false
            return th
        end

        
        taskLib.spawn = function(fn, ...)
            local co = taskThread(fn, 1, "spawn")
            local args = table.pack(...)
            local th = registerThread(co, "task.spawn")
            if Dumper then Dumper.onTask("spawn", co, fn, args) end
            if Dumper then Dumper.beginThread(co) end
            local results = table.pack(resumeScheduled(co, table.unpack(args, 1, args.n)))
            observeCompletion(co, results)
            local ok, err = results[1], results[2]
            if not ok then
                recordRuntimeError("task.spawn", err, co)
                th.dead = true
            elseif CO_STATUS(co) == "dead" then
                th.dead = true
            end
            return co
        end

        taskLib.defer = function(fn, ...)
            local co = taskThread(fn, 1, "defer")
            local args = table.pack(...)
            registerThread(co, "task.defer").queued = true
            if Dumper then Dumper.onTask("defer", co, fn, args) end
            table.insert(PENDING, { at = CLOCK, co = co, args = args, api = "task.defer" })
            return co
        end

        taskLib.delay = function(t, fn, ...)
            if type(t) ~= "number" then error("invalid argument #1 to 'delay' (number expected)", 2) end
            local co = taskThread(fn, 2, "delay")
            local args = table.pack(...)
            registerThread(co, "task.delay").queued = true
            if Dumper then Dumper.onTask("delay", co, fn, args, t) end
            table.insert(PENDING, {
                at = CLOCK + math.max(0, t),
                co = co,
                args = args,
                api = "task.delay",
            })
            return co
        end

        taskLib.cancel = function(co)
            if type(co) ~= "thread" then
                error("invalid argument #1 to 'cancel' (thread expected)", 2)
            end
            if co == CO_RUNNING() or CO_STATUS(co) == "running" or CO_STATUS(co) == "normal" then
                error("cannot cancel a running coroutine", 2)
            end
            if Dumper then Dumper.onCancel(co) end
            local target = ByCo[co]
            if target and not target.finished and not target.dead and CO_STATUS(co) ~= "dead" then
                target.finished = true
                taskStats.cancelled += 1
                Trace.task("cancelled", co, target.api, target.parentThread, target.scheduledAt)
            end
            Instances.clearSignalWait(co)
            CHILD_WAITS[co] = nil
            for i = #PENDING, 1, -1 do
                local entry = PENDING[i]
                if entry.co == co then
                    entry.cancelled = true
                    table.remove(PENDING, i)
                    if ByCo[co] then ByCo[co].dead = true end
                    if CO_CLOSE then pcall(CO_CLOSE, co) end
                    return
                end
            end
            local th = ByCo[co]
            if th and not th.dead then
                th.dead = true
                if CO_CLOSE then pcall(CO_CLOSE, co) end
            elseif not th and CO_CLOSE then
                pcall(CO_CLOSE, co)
            end
        end

        
        taskLib.wait = function(t)
            
            
            local seconds = math.max(0, tonumber(t) or 0)
            if seconds == 0 then seconds = FRAME end
            Trace.wait(seconds)
            Trace.replay("task.wait(" .. tostring(seconds) .. ")")
            local started = CLOCK
            local co = CO_RUNNING()
            if co and ByCo[co] then
                local th = ByCo[co]
                th.wakeAt = CLOCK + seconds
                th.ready = false
                th.waitReason = "timer"
                CO_YIELD()
                return CLOCK - started
            end
            
            if seconds > 0 then CLOCK = CLOCK + seconds end
            runPending()
            fireHeartbeat(seconds)
            return CLOCK - started
        end

        Instances.setChildWaitHandler(function(parent, name, timeout)
            local co = CO_RUNNING()
            if not co or not ByCo[co] then error("WaitForChild requires a scheduled thread", 2) end
            local deadline = timeout ~= nil and (CLOCK + math.max(0, timeout)) or nil
            CHILD_WAITS[co] = { parent = parent, name = name, args = table.pack(name, timeout) }
            while true do
                
                
                for _, child in ipairs(rawget(parent, "__children")) do
                    if rawget(child, "__props").Name == name then
                        CHILD_WAITS[co] = nil
                        return child
                    end
                end
                if deadline and CLOCK >= deadline then CHILD_WAITS[co] = nil; return nil end
                taskLib.wait(deadline and math.min(FRAME, deadline - CLOCK) or FRAME)
            end
        end)

        local phaseNotice = false
        local function switchPhase(phase, api)
            local co = CO_RUNNING()
            local th = co and ByCo[co]
            if not th then error(api .. " must run in a scheduled thread", 3) end
            if not phaseNotice then
                phaseNotice = true
                Trace.note("task parallel phases are simulated serially; no real parallel execution or Actor isolation")
            end
            if (th.phase or "serial") == phase then return end
            th.phase, th.wakeAt, th.ready = phase, CLOCK + FRAME, false
            Trace.call("task", api, { n = 0 })
            CO_YIELD()
        end
        taskLib.desynchronize = function() switchPhase("parallel", "desynchronize") end
        taskLib.synchronize = function() switchPhase("serial", "synchronize") end

        setGlobal("task", taskLib)
        registerLibrary(taskLib)
        for _, fn in pairs(taskLib) do
            local info = NATIVE_FUNCTIONS[fn]
            info.nparams, info.isvararg = 0, true
        end
        setGlobal("wait", function(t) return taskLib.wait(t or 1 / 30) end)
        setGlobal("delay", function(t, fn, ...) taskLib.delay(t, fn, ...) end)
        setGlobal("spawn", function(fn, ...) taskLib.defer(fn, ...) end)

        setGlobal("tick", function() return BASE_TIME + CLOCK end)
        setGlobal("time", function() return now() end)
        setGlobal("elapsedTime", function() return now() end)
        setGlobal("ElapsedTime", function() return now() end)
        setGlobal("Version", G.version)
        setGlobal("datetime", Types.DateTime.now)
        setGlobal("Settings", { LoadingEnabled = false })
    end

    local function describeError(err)
        if type(err) ~= "string" then return Trace.preview(err) end
        
        return (err:gsub("%f[%a][A-Za-z]:[/\\][^%s:]*", "<file>"))
    end

    local function traceback()
        local ok, tb = pcall(debug.traceback, "", 2)
        if not ok or type(tb) ~= "string" then return nil end
        return (tb:gsub("%f[%a][A-Za-z]:[/\\][^%s:]*", "<file>"))
    end

    local CO_RESUME = coroutine.resume
    local function guarded(co, ...)
        if Dumper then Dumper.beginThread(co) end
        local res = table.pack(resumeScheduled(co, ...))
        observeCompletion(co, res)
        return table.unpack(res, 1, res.n)
    end

    EnvLogger.guarded = guarded

    
    local function run(source)
        buildGlobals()
        installStdlib()
        if Config.moggedCompat then
            
            
            
            
            local stringCompat = {}
            for key, value in pairs(G.string) do
                if key ~= "split" then stringCompat[key] = value end
            end
            setGlobal("string", stringCompat)
            setGlobal("_VERSION", "Luau")
            setGlobal("_dump_detected", function() return nil end)
            setGlobal("_ZXC_FORCE_VM", true)
            setGlobal("error", function(message)
                Trace.note("suppressed MOGGED anti-tamper: " .. safeToString(message))
                return nil
            end)
        end
        installLoader()
        installTask()
        local finishSupport = installSupport({ globals = G, types = Types, instances = Instances, world = World,
            trace = Trace, dumper = Dumper, setGlobal = setGlobal, registerNative = registerNative,
            environment = ENV, registerEnvironment = function(env) SANDBOX_ENVS[env] = true end,
            isExecutor = function(fn) local info = type(fn) == "function" and nativeInfo(fn); return info and info.executor end }, codecs)
        for _, name in ipairs({ "string", "table", "math", "coroutine", "utf8", "bit32", "bit", "buffer", "os", "task" }) do
            local library = rawget(G, name)
            if type(library) == "table" and not table.isfrozen(library) then table.freeze(library) end
        end
        
        
        for key, value in pairs(G) do rawset(ENV, key, value) end
        if Config.globalNamespace == "executor" then
            
            
            for key, value in pairs(G) do rawset(GENV, key, value) end
        end

        
        
        Trace.sink = function(rec)
            print(Trace.REC .. Trace.jsonEncode(rec))
            if Trace.flush then Trace.flush() end
        end

        if Dumper then
            Dumper.start({ game = World.game, workspace = World.workspace, script = G.script })
        end

        local chunk, loadErr = loadstring(source, "=script")
        if not chunk then
            Trace.error("compile", describeError(loadErr))
            return
        end
        setfenv(chunk, ENV)

        
        local co = CO_CREATE(chunk)
        MainCo = co
        local th = newScheduled(co, "main")
        th.wakeAt, th.ready = CLOCK, true

        local ok, err = guarded(co)
        if not ok then
            recordRuntimeError("runtime", describeError(err), co, err)
            local tb = traceback()
            if tb then Trace.note(tb) end
            th.dead = true
        end

        
        local frames = 0
        local idleDrainUntil = nil
        while frames < MAX_FRAMES and not schedulerLimited do
            compactThreads()
            
            
            local target = nil
            for _, entry in ipairs(Threads) do
                if not entry.dead and CO_STATUS(entry.co) ~= "dead" and entry.wakeAt ~= math.huge
                    and (target == nil or entry.wakeAt < target) then
                    target = entry.wakeAt
                end
            end
            if Config.drainDelayed ~= false then
                
                
                for _, entry in ipairs(PENDING) do
                    if not entry.cancelled and (target == nil or entry.at < target) then target = entry.at end
                end
            elseif target ~= nil then
                for _, entry in ipairs(PENDING) do
                    if not entry.cancelled and entry.at < target then target = entry.at end
                end
            else
                
                
                if idleDrainUntil == nil then idleDrainUntil = CLOCK + MAX_IDLE_DRAIN end
                for _, entry in ipairs(PENDING) do
                    if not entry.cancelled and entry.at <= idleDrainUntil
                        and (target == nil or entry.at < target) then
                        target = entry.at
                    end
                end
            end
            if needsFrame() and (target == nil or CLOCK + FRAME < target) then target = CLOCK + FRAME end
            if target == nil then
                local waiting, modules = 0, 0
                for _, entry in ipairs(Threads) do
                    if not entry.dead and not entry.queued and entry.wakeAt == math.huge and CO_STATUS(entry.co) ~= "dead" then
                        waiting += 1
                        if entry.waitReason == "module" then modules += 1 end
                    end
                end
                if waiting > 0 then
                    Trace.limit(modules == waiting and "module-wait" or "signal-wait", 0, CLOCK,
                        "Simulation is idle with " .. tostring(waiting) .. " suspended thread(s), including "
                        .. tostring(modules) .. " module waiter(s); their remaining activity is not covered")
                end
                break
            end
            if target > MAX_VIRTUAL_TIME then
                if CLOCK >= MAX_VIRTUAL_TIME then
                    Trace.limit("virtual-time", MAX_VIRTUAL_TIME, CLOCK)
                    break
                end
                target = MAX_VIRTUAL_TIME
            end

            
            while CLOCK < target and frames < MAX_FRAMES do
                frames = frames + 1
                
                
                
                local before = CLOCK
                CLOCK = math.min(CLOCK + FRAME, target)
                fireHeartbeat(CLOCK - before)
                runPending()
            end

            
            for _, entry in ipairs(Threads) do
                if not entry.dead and entry.wakeAt <= CLOCK then
                    entry.ready = true
                end
            end
            runReady()
            runPending()
        end

        if frames >= MAX_FRAMES then Trace.limit("frames", MAX_FRAMES, CLOCK) end
        if Config.drainDelayed == false and #PENDING > 0 then Trace.limit("idle-drain", MAX_IDLE_DRAIN, CLOCK) end

        
        runPending()
        for co, waiting in pairs(CHILD_WAITS) do
            local th = ByCo[co]
            if th and not th.dead and CO_STATUS(co) ~= "dead" then
                if Dumper then Dumper.onCall(waiting.parent, "WaitForChild", waiting.args, { n = 0 }) end
                Trace.limit("child-wait", MAX_VIRTUAL_TIME, CLOCK, "Waiting for child "
                    .. string.format("%q", waiting.name) .. " in " .. Instances.fullNameInWorld(waiting.parent)
                    .. "; the simulated world does not contain this game object, so later activity is not covered")
            end
        end
        local active, queued, reasons, samples = 0, 0, {}, {}
        for _, entry in ipairs(Threads) do
            if not entry.dead and CO_STATUS(entry.co) ~= "dead" then
                active += 1
                local reason = CHILD_WAITS[entry.co] and "child" or entry.queued and "queued"
                    or entry.ready and "ready" or entry.waitReason
                    or (entry.wakeAt ~= math.huge and "timer" or "yield")
                reasons[reason] = (reasons[reason] or 0) + 1
                if entry.queued then queued += 1 end
                if #samples < 16 then
                    samples[#samples + 1] = { thread = Trace.threadId(entry.co), main = entry.co == MainCo, reason = reason,
                        api = entry.api, parentThread = entry.parentThread, scheduledAt = entry.scheduledAt,
                        wakeAt = entry.wakeAt ~= math.huge and entry.wakeAt or nil }
                end
            end
        end
        Trace.scheduler({ steps = math.min(schedulerSteps, Config.maxSchedulerSteps),
            stepLimit = Config.maxSchedulerSteps, limited = schedulerLimited, frames = frames,
            virtualTime = CLOCK, active = active, queued = queued, reasons = reasons, samples = samples, tasks = taskStats })
        Trace.filesystem(filesystemSummary())
        finishSupport()
    end

    EnvLogger.run = run
    EnvLogger.globals = G
    EnvLogger.dump = function()
        return Dumper and Dumper.source() or ""
    end

    return EnvLogger
end

return makeEnvLogger
