






local function makeInstances(Types, Trace, Dumper, CreatableClasses, ApiClasses, Reflection)
    local Vector2, Vector3, CFrame = Types.Vector2, Types.Vector3, Types.CFrame
    local Color3, UDim, UDim2 = Types.Color3, Types.UDim, Types.UDim2
    local Enum, BrickColor, TweenInfo = Types.Enum, Types.BrickColor, Types.TweenInfo
    local Rect, Region3, Ray = Types.Rect, Types.Region3, Types.Ray

    
    local TREE_EVENT = {}
    for _, name in ipairs({
        "ChildAdded", "ChildRemoved", "DescendantAdded", "DescendantRemoving",
        "AncestryChanged", "Changed", "Destroying", "AttributeChanged",
    }) do
        TREE_EVENT[name] = true
    end

    local Instances = {}
    local ALL_INSTANCES = {}
    local INSTANCE_TARGETS = setmetatable({}, { __mode = "k" })
    local REFERENCE_CACHE = setmetatable({}, { __mode = "k" })
    local function exposeInstance(value)
        local target = INSTANCE_TARGETS[value]
        if not target then return value end
        local reference = REFERENCE_CACHE[target]
        if reference == false then
            reference = Instances.cloneRef(target)
            REFERENCE_CACHE[target] = reference
        end
        return reference or value
    end
    local function exposeResult(value)
        if INSTANCE_TARGETS[value] then return exposeInstance(value) end
        if type(value) ~= "table" or getmetatable(value) ~= nil then return value end
        local copy
        for key, item in pairs(value) do
            if INSTANCE_TARGETS[item] then
                local exposed = exposeInstance(item)
                if not rawequal(exposed, item) then
                    copy = copy or table.clone(value)
                    copy[key] = exposed
                end
            end
        end
        return copy or value
    end
    Instances.expose = exposeInstance
    local DEBUG_IDS = setmetatable({}, { __mode = "k" })
    local nextDebugId = 0
    local debugScope = string.format("%016X", os.time())
    local READ_GUARD, WRITE_GUARD = nil, nil
    local TREE_CHANGED = function() end
    Instances.setTreeChangeHandler = function(fn) TREE_CHANGED = fn end

    
    local CURRENT_NAMECALL = setmetatable({}, { __mode = "k" })
    local nativeGetNamecall, nativeSetNamecall = __envlog_namecall, __envlog_setnamecall
    local NAME_CALL_HOOKS = setmetatable({}, { __mode = "k" })  
    local NAME_CALL_HOOKS_BY_CLASS = {}                        
    local plainDispatch                                          

    function Instances.getNameCallMethod()
        if nativeGetNamecall then return nativeGetNamecall() end
        return CURRENT_NAMECALL[coroutine.running()]
    end

    function Instances.setNameCallHook(target, fn)
        if type(target) == "string" then
            local prev = NAME_CALL_HOOKS_BY_CLASS[target]
            NAME_CALL_HOOKS_BY_CLASS[target] = fn
            return prev
        end
        local prev = NAME_CALL_HOOKS[target]
        NAME_CALL_HOOKS[target] = fn
        return prev
    end

    
    function Instances.plainDispatch(self, method, ...)
        return plainDispatch(self, method, ...)
    end

    
    local Signal = {}
    Signal.__type = "RBXScriptSignal"
    local SIGNAL_STATES = setmetatable({}, { __mode = "k" })
    local function signalState(self)
        local state = SIGNAL_STATES[self]
        if not state then error("RBXScriptSignal expected", 3) end
        return state
    end
    Signal.__index = function(self, key)
        signalState(self)
        local method = rawget(Signal, key)
        if type(method) == "function" and type(key) == "string" and key:sub(1, 1) ~= "_" then return method end
        error(tostring(key) .. " is not a valid member of RBXScriptSignal", 2)
    end
    Signal.__newindex = function() error("RBXScriptSignal is read only", 2) end
    Signal.__eq = function(a, b)
        return SIGNAL_STATES[a] ~= nil and SIGNAL_STATES[a] == SIGNAL_STATES[b]
    end
    local PublicSignalMT = {
        __type = "RBXScriptSignal",
        __eq = Signal.__eq,
        __newindex = Signal.__newindex,
        __index = function(self, key)
            signalState(self)
            if key == "Connect" or key == "ConnectParallel" or key == "Once" or key == "Wait" then return Signal[key] end
            if key == "connect" then return Signal.Connect end
            if key == "wait" then return Signal.Wait end
            return nil
        end,
    }
    local function signalView(signal)
        local view = setmetatable({}, PublicSignalMT)
        SIGNAL_STATES[view] = signalState(signal)
        return table.freeze(view)
    end
    local ConnectionMT = { __type = "RBXScriptConnection" }
    local CONNECTION_STATES = setmetatable({}, { __mode = "k" })
    ConnectionMT.__index = function(self, key)
        local state = CONNECTION_STATES[self]
        if not state then error("RBXScriptConnection expected", 2) end
        if key == "Connected" then return state.connected end
        if key == "Disconnect" or key == "disconnect" then return ConnectionMT.Disconnect end
        error(tostring(key) .. " is not a valid member of RBXScriptConnection", 2)
    end
    ConnectionMT.__newindex = function() error("RBXScriptConnection is read only", 2) end

    local function newSignal(name, owner)
        local signal = setmetatable({}, Signal)
        SIGNAL_STATES[signal] = {
            _name = name or "RBXScriptSignal",
            _event = name or "RBXScriptSignal",
            _owner = owner,
            _conns = {},
            _pending = {},
        }
        return table.freeze(signal)
    end

    
    local WAKE = function() end
    local SUSPEND = function() end
    local WAIT_FOR_CHILD
    local DISPATCH = function(name, fn, ...)
        local ok, err = pcall(fn, ...)
        if not ok then Trace.error("signal " .. tostring(name), tostring(err)) end
    end

    function Instances.setWakeHandler(fn)
        WAKE = fn
    end
    function Instances.setSuspendHandler(fn) SUSPEND = fn end
    function Instances.setSignalHandler(fn) DISPATCH = fn end
    function Instances.setChildWaitHandler(fn) WAIT_FOR_CHILD = fn end
    function Instances.suspendThread(co, reason) SUSPEND(co, reason) end
    function Instances.wakeThread(co, args) WAKE(co, args) end

    local WAITING_SIGNALS = setmetatable({}, { __mode = "k" })
    function Instances.clearSignalWait(co)
        local entry = WAITING_SIGNALS[co]
        if not entry then return end
        WAITING_SIGNALS[co] = nil
        local pending = signalState(entry.signal)._pending
        for i = #pending, 1, -1 do
            if pending[i] == co then table.remove(pending, i) end
        end
    end

    local function connect(self, fn, once)
        local state = signalState(self)
        if type(fn) ~= "function" then error("invalid argument #1 to 'Connect' (function expected)", 2) end
        local conn = table.freeze(setmetatable({}, ConnectionMT))
        CONNECTION_STATES[conn] = { connected = true, enabled = true, callback = fn,
            thread = coroutine.running(), signal = state, once = once }
        table.insert(state._conns, conn)
        local method = type(once) == "string" and once or once and "Once" or "Connect"
        Trace.call(state._name, method, { n = 1, "<function>" })
        if Dumper then Dumper.onSignal(state._owner, state._event, fn, conn, method) end
        return conn
    end

    function Signal:Connect(fn) return connect(self, fn, false) end

    function Signal:ConnectParallel(fn)
        Trace.note("ConnectParallel callbacks run serially in the offline simulator")
        return connect(self, fn, "ConnectParallel")
    end

    local function disconnect(self, quiet)
        local state = CONNECTION_STATES[self]
        if not state then error("RBXScriptConnection expected", 2) end
        if not state.connected then return end
        state.connected = false
        state.callback = nil
        if Dumper and not quiet then Dumper.onDisconnect(self) end
        for i, conn in ipairs(state.signal._conns) do
            if rawequal(conn, self) then table.remove(state.signal._conns, i) break end
        end
    end

    function ConnectionMT:Disconnect() return disconnect(self, false) end

    function Signal:Once(fn)
        signalState(self)
        if type(fn) ~= "function" then error("invalid argument #1 to 'Once' (function expected)", 2) end
        return connect(self, fn, true)
    end

    function Signal:Wait()
        local state = signalState(self)
        local co = coroutine.running()
        if not co then return end
        Instances.clearSignalWait(co)
        WAITING_SIGNALS[co] = { signal = self }
        table.insert(state._pending, co)
        SUSPEND(co)
        return coroutine.yield()
    end

    function Signal:Fire(...)
        local state = signalState(self)
        Trace.operation("signals")
        local args = table.pack(...)
        
        
        local pending = state._pending
        state._pending = {}
        local waits = {}
        for i, co in ipairs(pending) do waits[i] = WAITING_SIGNALS[co] end
        for _, conn in ipairs(table.clone(state._conns)) do
            local connection = CONNECTION_STATES[conn]
            if connection.connected and connection.enabled then
                local callback = connection.callback
                if connection.once == true then disconnect(conn, true) end
                DISPATCH(state._name, callback, table.unpack(args, 1, args.n))
            end
        end
        if #pending > 0 then
            for i, co in ipairs(pending) do
                
                
                if waits[i] and WAITING_SIGNALS[co] == waits[i] then
                    WAITING_SIGNALS[co] = nil
                    WAKE(co, args)
                end
            end
        end
    end

    function Signal:DisconnectAll()
        local state = signalState(self)
        for _, conn in ipairs(table.clone(state._conns)) do conn:Disconnect() end
        for _, co in ipairs(state._pending) do WAITING_SIGNALS[co] = nil end
        state._pending = {}
    end

    Instances.newSignal = newSignal
    Instances.fireSignal = function(signal, ...) return Signal.Fire(signal, ...) end
    Instances.signalInfo = function(signal)
        local state = signalState(signal)
        return state._owner, state._event
    end
    Instances.connections = function(signal)
        local state = SIGNAL_STATES[signal]
        if not state then error("RBXScriptSignal expected", 2) end
        return table.clone(state._conns)
    end
    Instances.connectionInfo = function(conn)
        local state = CONNECTION_STATES[conn]
        if not state then error("RBXScriptConnection expected", 2) end
        return { connected = state.connected, enabled = state.connected and state.enabled,
            callback = state.callback, thread = state.thread, name = state.signal._name }
    end
    Instances.enableConnection = function(conn, enabled)
        local state = CONNECTION_STATES[conn]
        if not state then error("RBXScriptConnection expected", 2) end
        if state.connected then state.enabled = enabled end
    end
    Instances.invokeConnection = function(conn, ...)
        local state = CONNECTION_STATES[conn]
        if not state then error("RBXScriptConnection expected", 2) end
        if state.connected then DISPATCH(state.signal._name, state.callback, ...) end
    end
    Instances.signalHasWork = function(signal)
        local state = signalState(signal)
        for _, conn in ipairs(state._conns) do
            local connection = CONNECTION_STATES[conn]
            if connection.connected and connection.enabled then return true end
        end
        for _, co in ipairs(state._pending) do
            if coroutine.status(co) ~= "dead" then return true end
        end
        return false
    end
    Instances.valueType = function(value)
        if INSTANCE_TARGETS[value] then return "Instance" end
        if SIGNAL_STATES[value] then return "RBXScriptSignal" end
        if CONNECTION_STATES[value] then return "RBXScriptConnection" end
        return nil
    end
    Instances.isInstance = function(value) return INSTANCE_TARGETS[value] ~= nil end
    Instances.resolve = function(value) return INSTANCE_TARGETS[value] end
    if Dumper then Dumper.isInstance = Instances.isInstance end

    
    local CLASSES = {}          
    local InstanceMT = {}       
    local METHOD_FUNCTIONS = setmetatable({}, { __mode = "k" })

    
    
    
    
    local ROOT_OF = {
        Object = true,
        PVInstance = { "Instance", "Object" },
        GuiBase = { "Instance", "Object" },
        GuiBase2d = { "GuiBase", "Instance", "Object" },
        LayerCollector = { "GuiBase2d", "GuiBase", "Instance", "Object" },
        GuiObject = { "GuiBase2d", "GuiBase", "Instance", "Object" },
        ServiceProvider = { "Instance", "Object" },
        WorldRoot = { "Model", "PVInstance", "Instance", "Object" },
        BaseScript = { "LuaSourceContainer", "Instance", "Object" },
        LuaSourceContainer = { "Instance", "Object" },
    }

    
    
    local PREFERRED_SUPER = {
        PlayerGui = "LayerCollector",
        CoreGui = "LayerCollector",
        StarterGui = "LayerCollector",
        BasePlayerGui = "Instance",
        ScreenGui = "LayerCollector",
        SurfaceGui = "LayerCollector",
        BillboardGui = "LayerCollector",
        PluginGui = "LayerCollector",
        TextButton = "GuiButton",
        TextBox = "TextLabel",
        ImageButton = "GuiButton",
        ScrollingFrame = "GuiObject",
        ViewportFrame = "GuiObject",
        Workspace = "WorldRoot",
        Actors = "Model",
        Part = "BasePart",
        MeshPart = "BasePart",
    }

    
    
    local EXTRA_SUPER = {
        GuiObject = "PVInstance",
    }

    local function defineClass(name, super, props, methods)
        local cls = CLASSES[name]
        local created = false
        if not cls then
            cls = { name = name, props = {}, methods = {}, events = {}, reflectedProps = {} }
            CLASSES[name] = cls
            Instances.classRevision = (Instances.classRevision or 0) + 1
            created = true
        end
        
        
        
        
        if created or cls.super == nil or cls.super == "" then
            local parent = super or cls.super
            if parent ~= cls.super then
                cls.super = parent
                Instances.classRevision = (Instances.classRevision or 0) + 1
            end
        end
        
        
        
        if created then
            cls.__stub = super == nil or super == ""
            if name == "Instance" then cls.__stub = false end
        end
        if props then for k, v in pairs(props) do cls.props[k] = v end end
        if methods then for k, v in pairs(methods) do cls.methods[k] = v end end
        return cls
    end

    Instances.defineClass = defineClass
    Instances.CLASSES = CLASSES

    
    local chainCache = {}
    local clsSuper = function(cls) return cls.super end
    local function chainKey(cls)
        if not cls then return nil end
        if cls.__key then return cls.__key end
        local parts = {}
        local cur = cls
        local seen = {}
        while cur and not seen[cur] do
            seen[cur] = true
            table.insert(parts, tostring(cur.name))
            cur = cur.super and CLASSES[cur.super] or nil
        end
        local key = table.concat(parts, "\1")
        cls.__key = key
        return key
    end

    
    
    
    local HIERARCHY = {
        Object = "",
        Instance = "Object",
        Players = "Instance",
        GuiBase = "Instance",
        GuiBase2d = "GuiBase",
        LayerCollector = "GuiBase2d",
        BasePlayerGui = "Instance",
        PlayerGui = "BasePlayerGui",
        CoreGui = "BasePlayerGui",
        StarterGui = "BasePlayerGui",
        GuiObject = "GuiBase2d",
        WorldRoot = "Model",
        Workspace = "WorldRoot",
        ServiceProvider = "Instance",
        DataModel = "ServiceProvider",
    }

    local function normalize(name)
        local cls = CLASSES[name]
        if not cls then return end
        if name == "Object" then return end
        local reflected = Reflection and Reflection.classes and Reflection.classes[name]
        local api = ApiClasses and ApiClasses[name]
        local canonical = reflected and reflected.super or (api and api.super or HIERARCHY[name])
        if canonical ~= nil and canonical ~= cls.super then
            if canonical == "" or CLASSES[canonical] then
                cls.super = canonical
                cls.__key = nil
                Instances.classRevision = (Instances.classRevision or 0) + 1
            end
        end
        if (cls.super == nil or cls.super == "") and name ~= "Object" then
            if CLASSES.Instance and name ~= "Instance" then
                cls.super = "Instance"
                cls.__key = nil
                Instances.classRevision = (Instances.classRevision or 0) + 1
            end
        end
    end

    local resolvedChains = {}
    local function classChain(name)
        local cached = resolvedChains[name]
        if cached and cached.revision == Instances.classRevision then return cached.chain end
        local probe = CLASSES[name]
        local chain = {}
        local seen = {}
        local cur = probe
        while cur and not seen[cur.name] do
            seen[cur.name] = true
            normalize(cur.name)
            table.insert(chain, cur)
            cur = clsSuper(cur) and CLASSES[clsSuper(cur)] or nil
        end
        resolvedChains[name] = { revision = Instances.classRevision, chain = chain }
        return chain
    end

    function Instances.hasClass(name)
        return CLASSES[name] ~= nil
    end

    local function classChainOld(name)
        local chain = {}
        local cur = CLASSES[name]
        local seen = {}
        while cur and not seen[cur] do
            seen[cur] = true
            table.insert(chain, cur)
            cur = cur.super and CLASSES[cur.super] or nil
        end
        return chain
    end

    Instances.getNameChain = function(name)
        local out = {}
        for _, cls in ipairs(classChain(name)) do table.insert(out, tostring(cls.name)) end
        return out
    end

    
    Instances.rawClassChain = classChain

    function Instances.debugClassInfo(name)
        local api = ApiClasses and ApiClasses[name]
        local cls = CLASSES[name]
        local parts = {}
        if cls then
            local cached = chainCache[chainKey(cls) or name]
            parts[#parts + 1] = "cached=" .. (cached and table.concat(Instances.chainNames(cached), ">") or "-")
            local node, guard = cls, 0
            while node and guard < 16 do
                parts[#parts + 1] = string.format("%s:%s", node.name, tostring(node.super))
                node = node.super and CLASSES[node.super] or nil
                guard = guard + 1
            end
        end
        return string.format("api=%s %s", api and tostring(api.super) or "nil", table.concat(parts, " "))
    end

    function Instances.chainNames(chain)
        local out = {}
        for _, cls in ipairs(chain) do out[#out + 1] = tostring(cls.name) end
        return out
    end

    function Instances.isA(inst, className)
        inst = INSTANCE_TARGETS[inst]
        if not inst then return false end
        local startClass = inst.__class
        if not startClass then return false end
        if className == "Instance" then
            
            
            return startClass ~= "Object"
        end
        for _, cls in ipairs(classChain(startClass)) do
            if cls.name == className then return true end
        end
        return false
    end

    Instances.classChain = classChain

    local function findMethod(className, method)
        for _, cls in ipairs(classChain(className)) do
            local m = cls.methods[method]
            if m then return m end
        end
        return nil
    end

    local function hasEvent(className, eventName)
        for _, cls in ipairs(classChain(className)) do
            if cls.events and cls.events[eventName] then return true end
        end
        return false
    end

    local function defaultProps(className)
        local out = {}
        local chain = classChain(className)
        local function cloneValue(value, seen)
            if type(value) ~= "table" then return value end
            local mt = getmetatable(value)
            if type(mt) == "table" and mt.__type then return value end
            seen = seen or {}
            if seen[value] then return seen[value] end
            local copy = {}
            seen[value] = copy
            for key, item in pairs(value) do copy[cloneValue(key, seen)] = cloneValue(item, seen) end
            return setmetatable(copy, mt)
        end
        
        for index = #chain, 1, -1 do
            for k, v in pairs(chain[index].props) do out[k] = cloneValue(v) end
        end
        return out
    end

    local function newInstance(className, props, quiet)
        local cls = CLASSES[className]
        
        
        
        if not cls and CreatableClasses and CreatableClasses[className] then
            cls = defineClass(className, "Instance", { Name = className }, {})
        end
        if not cls then
            Trace.missing("Instance.new", className)
            error("Invalid class name \"" .. tostring(className) .. "\"", 2)
        end
        local inst = setmetatable({
            __class = className,
            __props = defaultProps(className),
            __defaults = defaultProps(className),
            __children = {},
            __parent = nil,
            __signals = {},
        }, InstanceMT)
        INSTANCE_TARGETS[inst] = inst
        REFERENCE_CACHE[inst] = inst
        nextDebugId += 1
        DEBUG_IDS[inst] = tostring(nextDebugId)
        
        if inst.__props.Name == "" then inst.__props.Name = className end
        if props then
            for k, v in pairs(props) do inst.__props[k] = v end
        end
        if Dumper and not quiet then Dumper.onCreate(inst, className) end
        table.insert(ALL_INSTANCES, inst)
        return inst
    end

    Instances.clone = function(inst)
        if rawget(inst, "__props").Archivable == false then return nil end
        local class = rawget(inst, "__class")
        if not Instances.getClass(class) then
            
            return inst
        end
        local map = {}
        local function cloneTree(node)
            local out = newInstance(rawget(node, "__class"), nil, true)
            map[node] = out
            for k, v in pairs(rawget(node, "__props")) do
                if k == "Attributes" and type(v) == "table" then
                    local attrs = {}
                    for name, value in pairs(v) do attrs[name] = value end
                    out.__props[k] = attrs
                elseif k ~= "Parent" then
                    out.__props[k] = v
                end
            end
            if rawget(node, "__tags") then rawset(out, "__tags", table.clone(rawget(node, "__tags"))) end
            rawset(out, "__modelPivot", rawget(node, "__modelPivot"))
            rawset(out, "__floatCurveKeys", rawget(node, "__floatCurveKeys"))
            for _, child in ipairs(rawget(node, "__children")) do
                if rawget(child, "__props").Archivable ~= false then Instances.addChild(out, cloneTree(child)) end
            end
            return out
        end
        local copy = cloneTree(inst)
        for original, cloned in pairs(map) do
            for key, value in pairs(rawget(original, "__props")) do
                if map[value] then cloned.__props[key] = map[value] end
            end
        end
        return copy
    end

    Instances.newInstance = newInstance
    Instances.all = function()
        local out = {}
        for _, inst in ipairs(ALL_INSTANCES) do out[#out + 1] = exposeInstance(inst) end
        return out
    end
    Instances.nilInstances = function()
        local out = {}
        for _, inst in ipairs(ALL_INSTANCES) do if rawget(inst, "__parent") == nil then out[#out + 1] = exposeInstance(inst) end end
        return out
    end
    Instances.setCapabilityGuards = function(readGuard, writeGuard)
        READ_GUARD, WRITE_GUARD = readGuard, writeGuard
    end
    Instances.cloneRef = function(inst)
        inst = INSTANCE_TARGETS[inst]
        if not inst then error("Instance expected", 2) end
        local key = {}
        local ref = setmetatable({ [key] = inst }, {
            __class_key = key,
            __index = function(_, name)
                local value = inst[name]
                if type(value) == "function" then return function(_, ...) return value(inst, ...) end end
                return value
            end,
            __newindex = function(_, name, value) inst[name] = value end,
            __tostring = function() return tostring(inst) end,
        })
        INSTANCE_TARGETS[ref] = inst
        return ref
    end

    local function cacheTarget(value)
        local target = INSTANCE_TARGETS[value]
        if not target then error("Instance expected", 3) end
        return target
    end
    Instances.cacheInvalidate = function(value)
        REFERENCE_CACHE[cacheTarget(value)] = false
    end
    Instances.cacheIsCached = function(value)
        return REFERENCE_CACHE[cacheTarget(value)] ~= false
    end
    Instances.cacheReplace = function(value, replacement)
        local target = cacheTarget(value)
        cacheTarget(replacement)
        REFERENCE_CACHE[target] = replacement
    end

    local function getChildren(inst)
        return inst.__children
    end

    local function isAncestorOf(node, candidate)
        local cur = rawget(node, "__parent")
        local guard = 0
        while cur do
            guard = guard + 1
            if guard > 256 then return false end
            if rawequal(cur, candidate) then return true end
            cur = rawget(cur, "__parent")
        end
        return false
    end

    local function fireIfPresent(inst, name, ...)
        local signals = rawget(inst, "__signals")
        local signal = signals and signals[name]
        if signal then signal:Fire(...) end
    end

    local function fireThroughAncestors(parent, name, descendant)
        local cur = parent
        local guard = 0
        while cur do
            guard = guard + 1
            if guard > 256 then break end
            fireIfPresent(cur, name, descendant)
            cur = rawget(cur, "__parent")
        end
    end

    local function subtree(root, out)
        out[#out + 1] = root
        for _, child in ipairs(rawget(root, "__children")) do subtree(child, out) end
        return out
    end
    local function addChild(parent, child)
        if rawget(child, "__parent") == parent then return end
        local previous = rawget(child, "__parent")
        local nodes = subtree(child, {})
        if child.__parent then
            local old = child.__parent
            for _, node in ipairs(nodes) do fireThroughAncestors(old, "DescendantRemoving", node) end
            for i, c in ipairs(old.__children) do
                if rawequal(c, child) then table.remove(old.__children, i) break end
            end
            fireIfPresent(old, "ChildRemoved", child)
        end
        child.__parent = parent
        rawget(child, "__props").Parent = parent
        table.insert(parent.__children, child)
        fireIfPresent(parent, "ChildAdded", child)
        for _, node in ipairs(nodes) do
            fireIfPresent(node, "AncestryChanged", node, rawget(node, "__parent"))
            fireThroughAncestors(parent, "DescendantAdded", node)
        end
        TREE_CHANGED(nodes, previous, parent)
    end

    local function removeChild(parent, child)
        if rawget(child, "__parent") ~= parent then return end
        local nodes = subtree(child, {})
        for _, node in ipairs(nodes) do fireThroughAncestors(parent, "DescendantRemoving", node) end
        for i, c in ipairs(parent.__children) do
            if rawequal(c, child) then table.remove(parent.__children, i) break end
        end
        child.__parent = nil
        rawget(child, "__props").Parent = nil
        fireIfPresent(parent, "ChildRemoved", child)
        for _, node in ipairs(nodes) do fireIfPresent(node, "AncestryChanged", node, rawget(node, "__parent")) end
        TREE_CHANGED(nodes, parent, nil)
    end

    Instances.addChild = addChild
    Instances.removeChild = removeChild
    Instances.isAncestorOf = isAncestorOf
    Instances.getClass = function(name) return CLASSES[name] end
    Instances.classChain = classChain
    Instances.defaultProps = defaultProps
    Instances.findMethod = findMethod

    local function fullName(inst)
        local parts = {}
        local cur = inst
        local guard = 0
        while cur do
            guard = guard + 1
            if guard > 256 then
                table.insert(parts, 1, "<cycle>")
                break
            end
            table.insert(parts, 1, tostring(rawget(cur, "__props").Name or rawget(cur, "__class")))
            cur = rawget(cur, "__parent")
        end
        return table.concat(parts, ".")
    end

    Instances.fullName = fullName

    
    
    local function fullNameInWorld(inst)
        local parts = {}
        local cur = inst
        local guard = 0
        while cur do
            guard = guard + 1
            if guard > 256 then
                table.insert(parts, 1, "<cycle>")
                break
            end
            local name = tostring(rawget(cur, "__props").Name or rawget(cur, "__class"))
            if rawget(cur, "__class") == "DataModel" then name = "Game" end
            table.insert(parts, 1, name)
            cur = rawget(cur, "__parent")
        end
        
        
        if parts[1] ~= "Game" then
            table.insert(parts, 1, "Workspace")
            table.insert(parts, 1, "Game")
        end
        return table.concat(parts, ".")
    end
    Instances.fullNameInWorld = fullNameInWorld

    
    local METHOD_CACHE = setmetatable({}, { __mode = "k" })
    local METHOD_TARGETS = setmetatable({}, { __mode = "k" })
    local METHOD_HOOKS = setmetatable({}, { __mode = "k" })
    local METHOD_SNAPSHOTS = setmetatable({}, { __mode = "k" })
    function Instances.hookMethodFunction(target, replacement)
        local descriptor = METHOD_TARGETS[target]
        if not descriptor then return nil end
        local implementation, method = descriptor.implementation, descriptor.method
        local previous = METHOD_HOOKS[implementation]
        local original = function(receiver, ...)
            local self = INSTANCE_TARGETS[receiver]
            if not self or findMethod(self.__class, method) ~= implementation then
                error("Expected compatible Instance calling member function " .. method, 2)
            end
            local results = table.pack((previous or implementation)(self, ...))
            for i = 1, results.n do results[i] = exposeResult(results[i]) end
            return table.unpack(results, 1, results.n)
        end
        METHOD_FUNCTIONS[original] = method
        METHOD_SNAPSHOTS[original] = { implementation = implementation, hook = previous }
        local restored = METHOD_SNAPSHOTS[replacement]
        if restored and restored.implementation == implementation then
            METHOD_HOOKS[implementation] = restored.hook
        else
            METHOD_HOOKS[implementation] = replacement
        end
        return original
    end
    function Instances.isMethodHooked(target)
        local descriptor = METHOD_TARGETS[target]
        return descriptor ~= nil and METHOD_HOOKS[descriptor.implementation] ~= nil
    end
    local function methodProxy(self, method)
        local cache = METHOD_CACHE[self]
        if not cache then cache = {}; METHOD_CACHE[self] = cache end
        if cache[method] then return cache[method] end
        local proxy = function(...)
            local args = table.pack(...)
            
            
            if args.n == 0 or not Instances.same(args[1], self) then
                error("Expected ':' not '.' calling member function " .. method, 2)
            end
            local argv = {}
            for i = 2, args.n do argv[i - 1] = INSTANCE_TARGETS[args[i]] or args[i] end
            argv.n = args.n - 1
            local arr = { n = args.n }
            for i = 1, args.n do arr[i] = args[i] end
            CURRENT_NAMECALL[coroutine.running()] = method
            if nativeSetNamecall then nativeSetNamecall(method) end
            local hook = NAME_CALL_HOOKS[self] or NAME_CALL_HOOKS_BY_CLASS[self.__class]
            if hook then
                local packed = table.pack(pcall(hook, self, table.unpack(argv, 1, argv.n)))
                if not packed[1] then
                    Trace.error("namecall " .. method, tostring(packed[2]))
                    error(packed[2], 0)
                end
                
                
                if packed.n > 1 and packed[2] ~= nil then
                    Trace.call(fullName(self), method, arr)
                    if Dumper then
                        local results = { n = packed.n - 1 }
                        for i = 2, packed.n do results[i - 1] = packed[i] end
                        Dumper.onCall(self, method, argv, results)
                    end
                    return table.unpack(packed, 2, packed.n)
                end
            end
            Trace.call(fullName(self), method, arr)
            local fn = findMethod(self.__class, method)
            if not fn then
                Trace.missing(fullName(self) .. ":" .. method, nil)
                error("attempt to call method '" .. method .. "' (a nil value)", 2)
            end
            if Instances.validateMethod then Instances.validateMethod(self, method, argv) end
            local results = table.pack((METHOD_HOOKS[fn] or fn)(self, table.unpack(argv, 1, argv.n)))
            if Dumper then Dumper.onCall(self, method, argv, results) end
            for i = 1, results.n do results[i] = exposeResult(results[i]) end
            return table.unpack(results, 1, results.n)
        end
        METHOD_FUNCTIONS[proxy] = method
        local implementation = findMethod(self.__class, method)
        if implementation then METHOD_TARGETS[proxy] = { implementation = implementation, method = method } end
        cache[method] = proxy
        return proxy
    end
    Instances.isMethodFunction = function(fn) return METHOD_FUNCTIONS[fn] ~= nil end
    Instances.methodFunctionName = function(fn)
        if METHOD_FUNCTIONS[fn] then return METHOD_FUNCTIONS[fn] end
        for _, name in ipairs({ "Connect", "ConnectParallel", "Once", "Wait" }) do if Signal[name] == fn then return name end end
        if fn == ConnectionMT.Disconnect then return "Disconnect" end
        return nil
    end

    local HANDLE_STATES = setmetatable({}, { __mode = "k" })
    local HANDLE_IDS = setmetatable({}, { __mode = "k" })
    local nextHandleId = 0
    local HANDLE_WAIT
    local handleMethods = {}
    local function handleState(value)
        return assert(HANDLE_STATES[value], "InstanceHandle expected")
    end
    function handleMethods.Get(self)
        local target = handleState(self).reference[1]
        if target and not rawget(target, "__destroyed") then return target end
        return nil
    end
    function handleMethods.Wait(self, timeout)
        local state = handleState(self)
        if timeout ~= nil and (type(timeout) ~= "number" or timeout ~= timeout or timeout <= 0) then
            error("timeout must be a number greater than zero", 2)
        end
        local target = handleMethods.Get(self)
        if target or state.id == 0 then return target end
        if HANDLE_WAIT then HANDLE_WAIT(timeout) end
        return handleMethods.Get(self)
    end
    local function handlesEqual(a, b)
        local left, right = HANDLE_STATES[a], HANDLE_STATES[b]
        return left ~= nil and right ~= nil and left.id == right.id
    end
    local function handleIndex(self, key)
        handleState(self)
        if handleMethods[key] then return handleMethods[key] end
        error(tostring(key) .. " is not a valid member of InstanceHandle", 2)
    end
    local function newHandle(instance)
        local target = instance ~= nil and INSTANCE_TARGETS[instance] or nil
        if instance ~= nil and not target then error("Instance or nil expected", 2) end
        local id = 0
        if target then
            id = HANDLE_IDS[target]
            if not id then nextHandleId += 1; id = nextHandleId; HANDLE_IDS[target] = id end
        end
        local value = newproxy(true)
        local mt = getmetatable(value)
        mt.__index, mt.__eq = handleIndex, handlesEqual
        mt.__metatable = "The metatable is locked"
        mt.__newindex = function() error("InstanceHandle is read only", 2) end
        HANDLE_STATES[value] = { id = id, reference = setmetatable({ target }, { __mode = "v" }) }
        return Types.registerValue(value, "InstanceHandle")
    end
    METHOD_FUNCTIONS[newHandle] = "new"
    for name, fn in pairs(handleMethods) do METHOD_FUNCTIONS[fn] = name end
    Instances.InstanceHandle = table.freeze({ new = newHandle })
    Instances.setHandleWaitHandler = function(fn) HANDLE_WAIT = fn end

    
    function plainDispatch(self, method, ...)        
        
        if method == "__namecall" then method = Instances.getNameCallMethod() or method end
        local fn = findMethod(self.__class, method)
        if not fn then
            Trace.missing(fullName(self) .. ":" .. tostring(method), nil)
            error("attempt to call method '" .. tostring(method) .. "' (a nil value)", 2)
        end
        local args = table.pack(...)
        if Instances.validateMethod then Instances.validateMethod(self, method, args) end
        return (METHOD_HOOKS[fn] or fn)(self, table.unpack(args, 1, args.n))
    end

    local function propertyChanged(inst, key, value)
        fireIfPresent(inst, "Prop" .. key)
        if Instances.isA(inst, "ValueBase") then
            if key == "Value" then fireIfPresent(inst, "Changed", value) end
        else
            fireIfPresent(inst, "Changed", key)
        end
        if key == "OnInvoke" and type(value) == "function" then fireIfPresent(inst, "CallbackOnInvoke") end
    end
    Instances.propertyChanged = propertyChanged

    local function isAttachment(self)
        local className = rawget(self, "__class")
        return className == "Attachment" or className == "Bone"
    end

    local function isValue(value, name)
        if type(value) == "vector" then return name == "Vector3" end
        local mt = getmetatable(value)
        return type(mt) == "table" and mt.__type == name
    end

    local function ensureAttachmentState(self)
        if rawget(self, "__attachmentState") then return rawget(self, "__props") end
        local props = rawget(self, "__props")
        local cf = isValue(props.CFrame, "CFrame") and props.CFrame or CFrame.identity
        props.Position = isValue(props.Position, "Vector3") and props.Position or cf.Position
        local axis = isValue(props.Axis, "Vector3") and props.Axis or cf.RightVector
        local secondary = isValue(props.SecondaryAxis, "Vector3") and props.SecondaryAxis or cf.UpVector
        axis, secondary = Types.orthonormalAxes(axis, secondary)
        props.Axis, props.SecondaryAxis = axis, secondary
        props.CFrame = CFrame.fromMatrix(props.Position, axis, secondary)
        rawset(self, "__attachmentState", true)
        return props
    end

    local function attachmentParentCFrame(self)
        local parent = rawget(self, "__parent")
        if not parent then return CFrame.identity end
        if isAttachment(parent) then
            local pprops = ensureAttachmentState(parent)
            return attachmentParentCFrame(parent) * pprops.CFrame
        end
        local props = rawget(parent, "__props")
        return props and isValue(props.CFrame, "CFrame") and props.CFrame or CFrame.identity
    end

    local function attachmentWorldCFrame(self)
        return attachmentParentCFrame(self) * ensureAttachmentState(self).CFrame
    end

    local function rebuildAttachment(self, position, axis, secondary)
        local props = ensureAttachmentState(self)
        axis, secondary = Types.orthonormalAxes(axis or props.Axis, secondary or props.SecondaryAxis)
        props.Position = position or props.Position
        props.Axis, props.SecondaryAxis = axis, secondary
        props.CFrame = CFrame.fromMatrix(props.Position, axis, secondary)
    end

    local function attachmentComputed(self, key)
        local props = ensureAttachmentState(self)
        if key == "WorldCFrame" then return attachmentWorldCFrame(self) end
        if key == "WorldPosition" then return attachmentWorldCFrame(self).Position end
        if key == "WorldAxis" then return attachmentWorldCFrame(self).RightVector end
        if key == "WorldSecondaryAxis" then return attachmentWorldCFrame(self).UpVector end
        if key == "Orientation" or key == "WorldOrientation" then
            local cf = key == "Orientation" and props.CFrame or attachmentWorldCFrame(self)
            local x, y, z = cf:ToOrientation()
            return Vector3.new(math.deg(x), math.deg(y), math.deg(z))
        end
        if key == "Rotation" or key == "WorldRotation" then
            local cf = key == "Rotation" and props.CFrame or attachmentWorldCFrame(self)
            local x, y, z = cf:ToEulerAnglesXYZ()
            return Vector3.new(math.deg(x), math.deg(y), math.deg(z))
        end
        return props[key]
    end

    local function setAttachmentProperty(self, key, value)
        if not isAttachment(self) then return false end
        local props = ensureAttachmentState(self)
        if key == "CFrame" and isValue(value, "CFrame") then
            rebuildAttachment(self, value.Position, value.RightVector, value.UpVector)
        elseif key == "Position" and isValue(value, "Vector3") then
            rebuildAttachment(self, value)
        elseif key == "Axis" and isValue(value, "Vector3") then
            rebuildAttachment(self, nil, value, props.SecondaryAxis)
        elseif key == "SecondaryAxis" and isValue(value, "Vector3") then
            rebuildAttachment(self, nil, props.Axis, value)
        elseif key == "WorldCFrame" and isValue(value, "CFrame") then
            local localCf = attachmentParentCFrame(self):ToObjectSpace(value)
            rebuildAttachment(self, localCf.Position, localCf.RightVector, localCf.UpVector)
        elseif key == "WorldPosition" and isValue(value, "Vector3") then
            rebuildAttachment(self, attachmentParentCFrame(self):PointToObjectSpace(value))
        elseif key == "WorldAxis" and isValue(value, "Vector3") then
            rebuildAttachment(self, nil, attachmentParentCFrame(self):VectorToObjectSpace(value), props.SecondaryAxis)
        elseif key == "WorldSecondaryAxis" and isValue(value, "Vector3") then
            rebuildAttachment(self, nil, props.Axis, attachmentParentCFrame(self):VectorToObjectSpace(value))
        elseif (key == "Orientation" or key == "Rotation" or key == "WorldOrientation"
            or key == "WorldRotation") and isValue(value, "Vector3") then
            local constructor = (key == "Rotation" or key == "WorldRotation")
                and CFrame.fromEulerAnglesXYZ or CFrame.fromOrientation
            local rotation = constructor(math.rad(value.X), math.rad(value.Y), math.rad(value.Z))
            if key == "WorldOrientation" or key == "WorldRotation" then
                rotation = attachmentParentCFrame(self).Rotation:ToObjectSpace(rotation)
            end
            rebuildAttachment(self, nil, rotation.RightVector, rotation.UpVector)
        else
            return false
        end
        return true
    end

    
    
    local function isSpatial(self)
        return Instances.isA(self, "BasePart") or rawget(self, "__class") == "Camera"
    end
    local function spatialComputed(self, key)
        local props = rawget(self, "__props")
        local cf = props.CFrame or CFrame.identity
        if key == "CFrame" then return cf end
        if key == "Position" then return cf.Position end
        local x, y, z
        if key == "Orientation" then x, y, z = cf:ToOrientation()
        else x, y, z = cf:ToEulerAnglesXYZ() end
        return Vector3.new(math.deg(x), math.deg(y), math.deg(z))
    end
    local function setSpatialProperty(self, key, value)
        if not isSpatial(self) then return false end
        local props = rawget(self, "__props")
        local cf = props.CFrame or CFrame.identity
        if key == "CFrame" and isValue(value, "CFrame") then
            props.CFrame = value
        elseif key == "Position" and isValue(value, "Vector3") then
            props.CFrame = cf.Rotation + value
        elseif (key == "Orientation" or key == "Rotation") and isValue(value, "Vector3") then
            local constructor = key == "Orientation" and CFrame.fromOrientation or CFrame.Angles
            props.CFrame = constructor(math.rad(value.X), math.rad(value.Y), math.rad(value.Z)) + cf.Position
        else
            return false
        end
        props.Position = props.CFrame.Position
        props.Orientation = spatialComputed(self, "Orientation")
        props.Rotation = spatialComputed(self, "Rotation")
        return true
    end

    local TYPE_ALIAS = { Bool = "bool", String = "string", Float32 = "float", Float64 = "double",
        Int32 = "int", Int64 = "int64", Ref = "Instance", ContentId = "string" }
    local scalarBounds = {
        BasePart = { Transparency = { 0, 1 }, LocalTransparencyModifier = { 0, 1 }, Reflectance = { 0, 1 } },
        Decal = { Transparency = { 0, 1 } },
        Atmosphere = { Density = { 0, 1 }, Offset = { -1, 1 }, Glare = { 0, 10 }, Haze = { 0, 10 } },
        Fire = { Size = { 2, 30 }, Heat = { -25, 25 } },
        Smoke = { Size = { 0.1, 100 }, Opacity = { 0, 1 }, RiseVelocity = { -25, 25 } },
        Beam = { LightEmission = { 0, 1 }, LightInfluence = { 0, 1 }, TextureLength = { 0.1, math.huge } },
        Trail = { LightEmission = { 0, 1 }, LightInfluence = { 0, 1 }, TextureLength = { 0.1, math.huge } },
        Humanoid = { JumpPower = { 0, 1000 }, JumpHeight = { 0, 1000 }, HipHeight = { 0, 2048 } },
        Explosion = { BlastRadius = { 0, 100 } },
        Camera = { FieldOfView = { 1, 120 } },
    }
    local scalarScratch = buffer.create(4)
    local function actualType(value)
        return Instances.resolve(value) and "Instance" or Types.valueType(value) or type(value)
    end
    local function propertyType(self, key)
        local className = rawget(self, "__class")
        local reflected = Instances.getPropertyInfo(className, key)
        local apiType
        for _, cls in ipairs(classChain(className)) do
            local api = ApiClasses and ApiClasses[cls.name]
            if api and api.props and api.props[key] then apiType = api.props[key]; break end
        end
        local valueType = reflected and reflected.type or apiType
        valueType = TYPE_ALIAS[valueType] or valueType
        if valueType == "Instance" and apiType and CLASSES[apiType] then valueType = apiType end
        return valueType, reflected
    end

    local function validateProperty(self, key, value, privileged)
        if ((key == "OnInvoke" and Instances.isA(self, "BindableFunction"))
            or (Instances.isCallbackMember and Instances.isCallbackMember(self, key)))
            and value ~= nil and type(value) ~= "function" then
            return nil, "Unable to cast value to function"
        end
        local vt, info = propertyType(self, key)
        if TREE_EVENT[key] or hasEvent(rawget(self, "__class"), key) or findMethod(rawget(self, "__class"), key) then
            return nil, key .. " is not a writable property"
        end
        if key == "ClassName" or (info and info.scriptability == "Read" and not privileged) then
            return nil, key .. " is a read only property"
        end
        if not vt then return value end 
        if vt == "bool" or vt == "boolean" then
            if type(value) ~= "boolean" then return nil, "Unable to cast value to bool" end
        elseif vt == "int" or vt == "int64" or vt == "float" or vt == "double" or vt == "number" then
            if type(value) ~= "number" then return nil, "Unable to cast value to " .. vt end
            if vt == "int" or vt == "int64" then
                if value ~= value then return nil, "Unable to cast NaN to " .. vt end
                value = rawget(self, "__class") == "IntValue" and key == "Value" and math.round(value)
                    or (value < 0 and math.ceil(value) or math.floor(value))
                value = math.clamp(value, vt == "int" and -2147483648 or -9223372036854775808,
                    vt == "int" and 2147483647 or 9223372036854774784)
            end
        elseif vt == "string" or vt == "ProtectedString" or vt == "BinaryString" or vt == "SharedString" then
            if type(value) ~= "string" then return nil, "Unable to cast value to string" end
        elseif vt == "Instance" or CLASSES[vt] then
            if value ~= nil and (type(value) ~= "table" or not rawget(value, "__class")
                or not Instances.isA(value, vt)) then return nil, "Unable to cast value to Object" end
        elseif vt:sub(1, 5) == "Enum." or Enum[vt] ~= nil then
            local enumName = vt:gsub("^Enum%.", "")
            local enum, requested = Enum[enumName], value
            if type(value) == "string" then value = enum and enum:FromName(value) or value
            elseif type(value) == "number" and enum then
                value = enum:FromValue(value) or value
            end
            if not isValue(value, "EnumItem") or value.EnumType ~= enum then
                local detail
                if type(requested) == "string" then
                    detail = "Invalid value " .. string.format("%q", requested) .. " for enum " .. enumName
                elseif type(requested) == "number" then
                    detail = "Invalid value " .. tostring(requested) .. " for enum " .. enumName
                else
                    detail = enumName .. " expected, got " .. actualType(requested)
                end
                return nil, "Unable to assign property " .. key .. ". " .. detail
            end
        elseif Types[vt] then
            if not (value == nil and key == "CustomPhysicalProperties") and not isValue(value, vt) then
                return nil, "Unable to assign property " .. key .. ". "
                    .. (vt == "CFrame" and "CoordinateFrame" or vt) .. " expected, got " .. actualType(value)
            end
        end
        if type(value) == "number" then
            for _, cls in ipairs(classChain(rawget(self, "__class"))) do
                local bounds = scalarBounds[cls.name] and scalarBounds[cls.name][key]
                if bounds then value = math.clamp(value, bounds[1], bounds[2]); break end
            end
            -- Lighting's derived clock keeps the minute API's fractional seconds.
            if info and info.type == "Float32" and not (key == "ClockTime" and rawget(self, "__class") == "Lighting") then
                buffer.writef32(scalarScratch, 0, value)
                value = buffer.readf32(scalarScratch, 0)
            end
        end
        if key == "Size" and Instances.isA(self, "BasePart") then
            value = Vector3.new(math.clamp(value.X, 0.001, 2048), math.clamp(value.Y, 0.001, 2048), math.clamp(value.Z, 0.001, 2048))
        end
        return value
    end
    Instances.validateProperty = validateProperty

    local ATT_KEYS = { "CFrame", "Position", "Axis", "SecondaryAxis", "Orientation", "Rotation",
        "WorldCFrame", "WorldPosition", "WorldAxis", "WorldSecondaryAxis", "WorldOrientation", "WorldRotation" }
    local SPATIAL_KEYS = { "CFrame", "Position", "Orientation", "Rotation" }
    local function timeOfDaySeconds(value)
        local hours, minutes, seconds = value:match("^%s*(%d+):(%d+):(%d+%.?%d*)%s*$")
        if not hours then hours, minutes = value:match("^%s*(%d+):(%d+)%s*$") end
        if not hours then return nil end
        local result = tonumber(hours) * 3600 + tonumber(minutes) * 60 + (tonumber(seconds) or 0)
        return result < math.huge and result % 86400 or nil
    end
    local function lightingSeconds(self)
        local seconds = rawget(self, "__lightingSeconds")
        if seconds ~= nil then return seconds end
        local props = rawget(self, "__props")
        return (props.TimeOfDay and timeOfDaySeconds(props.TimeOfDay)) or (props.ClockTime or 14) * 3600
    end
    local function clockString(seconds)
        local whole = math.floor(seconds) % 86400
        return string.format("%02d:%02d:%02d", math.floor(whole / 3600), math.floor(whole / 60) % 60, whole % 60)
    end
    local function observedProperty(self, key)
        if key == "Parent" then return rawget(self, "__parent") end
        if rawget(self, "__class") == "Lighting" then
            if key == "ClockTime" then return lightingSeconds(self) / 3600 end
            if key == "TimeOfDay" then return clockString(lightingSeconds(self)) end
        end
        if isAttachment(self) and table.find(ATT_KEYS, key) then return attachmentComputed(self, key) end
        if isSpatial(self) and table.find(SPATIAL_KEYS, key) then return spatialComputed(self, key) end
        return rawget(self, "__props")[key]
    end
    local function spatialSnapshot(self, key)
        local snapshot, seen = {}, {}
        local function capture(inst, keys)
            seen[inst] = seen[inst] or {}
            for _, name in ipairs(keys) do
                if not seen[inst][name] then
                    seen[inst][name] = true
                    snapshot[#snapshot + 1] = { inst = inst, key = name, old = observedProperty(inst, name) }
                end
            end
        end
        capture(self, { key })
        if rawget(self, "__class") == "Lighting" and (key == "ClockTime" or key == "TimeOfDay") then
            capture(self, { "ClockTime", "TimeOfDay" })
        end
        if key == "Parent" or table.find(ATT_KEYS, key) then
            if isAttachment(self) then capture(self, ATT_KEYS)
            elseif isSpatial(self) and key ~= "Parent" then capture(self, SPATIAL_KEYS) end
            local function walk(inst)
                for _, child in ipairs(rawget(inst, "__children")) do
                    if isAttachment(child) then capture(child, ATT_KEYS) end
                    walk(child)
                end
            end
            walk(self)
        end
        return snapshot
    end

    InstanceMT.__index = function(self, key)
        if type(key) ~= "string" then return nil end
        if key:sub(1, 2) == "__" then return rawget(self, key) end

        if key == "ClassName" then
            return rawget(self, "__class")
        end
        if READ_GUARD then
            local handled, value, message = READ_GUARD(self, key)
            if handled then
                if message then error(message, 0) end
                return value
            end
        end
        if Instances.propertyAccessBlocked and Instances.propertyAccessBlocked(self, key) then
            error(key .. " is not a scriptable property", 0)
        end
        if Instances.propertyAlias then key = Instances.propertyAlias(self, key) end
        if Instances.computedProperty then
            local handled, value = Instances.computedProperty(self, key)
            if handled then
                Trace.prop(fullName(self), key, value)
                if Dumper then Dumper.onRead(self, key, value) end
                return value
            end
        end
        if key == "Parent" then
            local parent = rawget(self, "__parent")
            if Dumper then Dumper.onRead(self, key, parent) end
            return exposeInstance(parent)
        end
        if rawget(self, "__class") == "Lighting" and (key == "ClockTime" or key == "TimeOfDay") then
            local value = observedProperty(self, key)
            Trace.prop(fullName(self), key, value)
            if Dumper then Dumper.onRead(self, key, value) end
            return value
        end
        if isAttachment(self) and (key == "CFrame" or key == "Position" or key == "Axis"
            or key == "SecondaryAxis" or key == "WorldCFrame" or key == "WorldPosition"
            or key == "WorldAxis" or key == "WorldSecondaryAxis" or key == "Orientation"
            or key == "Rotation" or key == "WorldOrientation" or key == "WorldRotation") then
            local computed = attachmentComputed(self, key)
            Trace.prop(fullName(self), key, computed)
            if Dumper then Dumper.onRead(self, key, computed) end
            return computed
        end
        if (key == "CFrame" or key == "Position" or key == "Orientation" or key == "Rotation")
            and isSpatial(self) then
            local computed = spatialComputed(self, key)
            Trace.prop(fullName(self), key, computed)
            if Dumper then Dumper.onRead(self, key, computed) end
            return computed
        end

        
        
        
        
        if TREE_EVENT[key] then
            return signalFor(self, key)
        end
        local sigs = rawget(self, "__signals")
        local sig = sigs and sigs[key]
        if sig then
            return signalView(sig)
        end
        if hasEvent(rawget(self, "__class"), key) then
            return signalFor(self, key)
        end
        if rawget(self, "__class") == "BindableEvent" and key == "Event" then
            return signalFor(self, key)
        end

        local props = rawget(self, "__props")
        local value = props[key]
        if value ~= nil then
            Trace.prop(fullName(self), key, value)
            if Dumper then Dumper.onRead(self, key, value) end
            return exposeInstance(value)
        end
        if findMethod(rawget(self, "__class"), key) then
            return methodProxy(self, key)
        end

        
        
        if NAME_CALL_HOOKS[self] or NAME_CALL_HOOKS_BY_CLASS[rawget(self, "__class")] then
            return methodProxy(self, key)
        end

        
        local children = rawget(self, "__children")
        for _, child in ipairs(children) do
            if rawget(child, "__props").Name == key then
                Trace.prop(fullName(self), key, child)
                if Dumper then Dumper.onRead(self, key, child) end
                return exposeInstance(child)
            end
        end
        
        
        
        
        if propertyType(self, key) ~= nil then
            Trace.prop(fullName(self), key, nil)
            if Dumper then Dumper.onRead(self, key, nil) end
            return nil
        end

        Trace.prop(fullName(self), key, nil)
        
        
        
        local className = rawget(self, "__class")
        local objectName = tostring(props.Name or className)
        error(tostring(key) .. " is not a valid member of " .. className .. " \"" .. objectName .. "\"", 0)
    end

    local function writeProperty(self, key, value, internal, privileged)
        if type(key) ~= "string" or key:sub(1, 2) == "__" then
            rawset(self, key, value)
            return
        end

        local props = rawget(self, "__props")
        local function reject(message)
            Trace.rejected(fullName(self), key, value, message)
            if Dumper then Dumper.onRejected(self, key, message) end
            error(message, 0)
        end
        if WRITE_GUARD and not privileged then
            local handled, message = WRITE_GUARD(self, key, value)
            if handled then
                if message then reject(message) end
                return
            end
        end
        if not privileged and Instances.propertyAccessBlocked and Instances.propertyAccessBlocked(self, key) then
            reject(key .. " is not a scriptable property")
        end
        if Instances.propertyAlias then key = Instances.propertyAlias(self, key) end
        if key == "Parent" and rawget(self, "__destroyed") then
            reject("The Parent property of " .. tostring(props.Name) .. " is locked, current parent: NULL")
        end
        if key == "Parent" and rawget(self, "__serviceParentLocked") and value ~= rawget(self, "__parent") then
            reject("The Parent property of " .. tostring(props.Name) .. " is locked")
        end
        local requested = value
        value = INSTANCE_TARGETS[value] or value
        local validated, message = validateProperty(self, key, value, privileged)
        if message then reject(message) end
        value = validated
        local clockSeconds
        if rawget(self, "__class") == "Lighting" and (key == "ClockTime" or key == "TimeOfDay") then
            if key == "TimeOfDay" then clockSeconds = timeOfDaySeconds(value)
            elseif value == value and math.abs(value) < math.huge then clockSeconds = (value % 24) * 3600 end
            if clockSeconds == nil then reject("Invalid Lighting time value") end
        end
        if key == "Parent" and value ~= nil and (rawequal(value, self) or isAncestorOf(value, self)) then
            reject("Attempt to set parent of " .. tostring(rawget(self, "__class")) .. " to itself or to one of its descendants")
        end
        local oldValue = observedProperty(self, key)
        local snapshot = spatialSnapshot(self, key)
        if key == "Parent" then
            local old = rawget(self, "__parent")
            if old ~= value then
                if value ~= nil then addChild(value, self)
                elseif old then removeChild(old, self) end
            end
            props.Parent = value
        elseif clockSeconds ~= nil then
            rawset(self, "__lightingSeconds", clockSeconds)
            props.ClockTime, props.TimeOfDay = clockSeconds / 3600, clockString(clockSeconds)
        elseif not setAttachmentProperty(self, key, value) and not setSpatialProperty(self, key, value) then
            props[key] = value
        end
        local effective = observedProperty(self, key)
        if key == "WorldPivot" and Instances.isA(self, "Model") then rawset(self, "__modelPivot", value) end
        if not internal then
            Trace.setprop(fullName(self), key, effective, requested, effective ~= oldValue)
            if Dumper then Dumper.onSet(self, key, requested) end
        end
        local changes = {}
        for _, entry in ipairs(snapshot) do
            local new = observedProperty(entry.inst, entry.key)
            if entry.old ~= new then changes[#changes + 1] = { entry.inst, entry.key, new } end
        end
        for _, change in ipairs(changes) do propertyChanged(change[1], change[2], change[3]) end
    end

    Instances.readPrivilegedProperty = function(self, key)
        if key == "ClassName" then return rawget(self, "__class") end
        if Instances.propertyAlias then key = Instances.propertyAlias(self, key) end
        if Instances.computedProperty then
            local handled, value = Instances.computedProperty(self, key)
            if handled then
                Trace.prop(fullName(self), key, value)
                if Dumper then Dumper.onRead(self, key, value) end
                return value
            end
        end
        local value = observedProperty(self, key)
        Trace.prop(fullName(self), key, value)
        if Dumper then Dumper.onRead(self, key, value) end
        return exposeInstance(value)
    end
    Instances.writePrivilegedProperty = function(self, key, value)
        return writeProperty(self, key, value, false, true)
    end

    InstanceMT.__tostring = function(self)
        return rawget(self, "__class") .. " \"" .. tostring(rawget(self, "__props").Name) .. "\""
    end
    InstanceMT.__eq = function(a, b)
        
        return rawequal(a, b)
    end

Instances.InstanceMT = InstanceMT





function Instances.same(a, b)
    local left, right = INSTANCE_TARGETS[a], INSTANCE_TARGETS[b]
    return left ~= nil and rawequal(left, right)
end

    
    function signalFor(inst, name)
        local sigs = rawget(inst, "__signals")
        if not sigs[name] then sigs[name] = newSignal(name, inst) end
        return signalView(sigs[name])
    end

    Instances.signalFor = signalFor

    local function destroyInstance(self)
        if rawget(self, "__destroyed") then return end
        rawset(self, "__destroyed", true)
        fireIfPresent(self, "Destroying")
        for _, child in ipairs(table.clone(rawget(self, "__children"))) do destroyInstance(child) end
        local parent = rawget(self, "__parent")
        if parent then removeChild(parent, self); propertyChanged(self, "Parent", nil) end
        for _, signal in pairs(rawget(self, "__signals")) do signal:DisconnectAll() end
        rawget(self, "__props").Destroyed = true
    end

    local TAG_CHANGED = function() end
    Instances.setTagChangeHandler = function(fn) TAG_CHANGED = fn end
    local function checkTag(self, tag)
        if type(self) ~= "table" or not rawget(self, "__class") then error("Instance expected", 3) end
        if type(tag) ~= "string" then error("string expected for tag", 3) end
    end
    function Instances.hasTag(self, tag)
        checkTag(self, tag)
        local tags = rawget(self, "__tags")
        return tags ~= nil and tags[tag] == true
    end
    function Instances.getTags(self)
        local out = {}
        for tag in pairs(rawget(self, "__tags") or {}) do out[#out + 1] = tag end
        return out
    end
    function Instances.addTag(self, tag)
        checkTag(self, tag)
        if Instances.hasTag(self, tag) then return end
        local tags = rawget(self, "__tags") or {}
        rawset(self, "__tags", tags)
        tags[tag] = true
        TAG_CHANGED(self, tag, true)
    end
    function Instances.removeTag(self, tag)
        checkTag(self, tag)
        if not Instances.hasTag(self, tag) then return end
        rawget(self, "__tags")[tag] = nil
        TAG_CHANGED(self, tag, false)
    end

    local function selectorValue(text)
        text = text:match("^%s*(.-)%s*$")
        if text == "true" then return true end
        if text == "false" then return false end
        if text == "nil" then return nil end
        local number = tonumber(text)
        if number ~= nil then return number end
        local quote = text:sub(1, 1)
        if (quote == '"' or quote == "'") and text:sub(-1) == quote then
            return text:sub(2, -2)
        end
        return nil, "unsupported selector value"
    end

    local function descendantsOf(root)
        local out, pending = {}, {}
        local children = rawget(root, "__children")
        if #children > 10000 then error("QueryDescendants result limit reached", 3) end
        for index = #children, 1, -1 do pending[#pending + 1] = children[index] end
        while #pending > 0 do
            if #out >= 10000 then error("QueryDescendants result limit reached", 3) end
            local node = table.remove(pending)
            out[#out + 1] = node
            local nested = rawget(node, "__children")
            if #out + #pending + #nested > 10000 then
                error("QueryDescendants result limit reached", 3)
            end
            for index = #nested, 1, -1 do pending[#pending + 1] = nested[index] end
        end
        return out
    end

    local function queryDescendants(self, selector)
        if type(selector) ~= "string" then error("QueryDescendants expects a string selector", 2) end
        if #selector > 512 then error("QueryDescendants selector exceeds 512 bytes", 2) end

        local ancestorClass, tag, hasClass, hasAttribute, hasValue = selector:match(
            "^([%w_]+)%.([%w_]+):has%(%>%s*([%w_]+)%[%$([%w_]+)%s*=%s*(.-)%]%s*%)$")
        local parentClass, childClass, property, notValue
        if not ancestorClass then
            parentClass, childClass, property, notValue = selector:match(
                "^([%w_]+)%s*>%s*([%w_]+):not%(%[([%w_]+)%s*=%s*(.-)%]%s*%)$")
        end
        if not ancestorClass and not parentClass then
            error("Unsupported QueryDescendants selector", 2)
        end

        local expected, valueError = selectorValue(ancestorClass and hasValue or notValue)
        if valueError then error(valueError, 2) end
        local out = {}
        for _, candidate in ipairs(descendantsOf(self)) do
            if ancestorClass then
                if Instances.isA(candidate, ancestorClass) and Instances.hasTag(candidate, tag) then
                    for _, child in ipairs(rawget(candidate, "__children")) do
                        local attrs = rawget(child, "__props").Attributes
                        if Instances.isA(child, hasClass) and attrs and attrs[hasAttribute] == expected then
                            out[#out + 1] = candidate
                            break
                        end
                    end
                end
            elseif Instances.isA(candidate, childClass)
                and rawget(candidate, "__parent")
                and Instances.isA(rawget(candidate, "__parent"), parentClass)
                and observedProperty(candidate, property) ~= expected then
                out[#out + 1] = candidate
            end
        end
        return out
    end

    local function propertyDefault(self, key)
        local defaults = rawget(self, "__defaults") or {}
        local value = defaults[key]
        if value ~= nil then return value end
        if isSpatial(self) then
            local frame = defaults.CFrame or CFrame.identity
            if key == "CFrame" then return frame end
            if key == "Position" then return frame.Position end
            if key == "Rotation" or key == "Orientation" then
                local x, y, z
                if key == "Rotation" then x, y, z = frame:ToEulerAnglesXYZ()
                else x, y, z = frame:ToOrientation() end
                return Vector3.new(math.deg(x), math.deg(y), math.deg(z))
            end
        end
        return nil
    end

    local function isPropertyModified(self, key)
        if type(key) ~= "string" then error("property name must be a string", 2) end
        if propertyType(self, key) == nil then error(key .. " is not a valid property", 2) end
        local default = propertyDefault(self, key)
        return default ~= nil and observedProperty(self, key) ~= default or false
    end

    local function resetPropertyToDefault(self, key)
        if type(key) ~= "string" then error("property name must be a string", 2) end
        if propertyType(self, key) == nil then error(key .. " is not a valid property", 2) end
        local default = propertyDefault(self, key)
        if default == nil then error("No default value is available for " .. key, 2) end
        writeProperty(self, key, default, false)
    end

    InstanceMT.__newindex = writeProperty
    Instances.setInternalProperty = function(self, key, value) writeProperty(self, key, value, true) end

    defineClass("Instance", nil, {
        Name = "",
        Parent = nil,
        Archivable = true,
        Attributes = {},
    }, {
        AddTag = Instances.addTag,
        RemoveTag = Instances.removeTag,
        HasTag = Instances.hasTag,
        GetTags = Instances.getTags,
        IsA = function(self, className)
            return Instances.isA(self, className)
        end,
        IsDescendantOf = function(self, ancestor)
            local node = rawget(self, "__parent")
            while node do
                if node == ancestor then return true end
                node = rawget(node, "__parent")
            end
            return false
        end,
        IsAncestorOf = function(self, descendant)
            if type(descendant) ~= "table" then return false end
            local node = rawget(descendant, "__parent")
            while node do
                if node == self then return true end
                node = rawget(node, "__parent")
            end
            return false
        end,
        GetFullName = function(self) return fullName(self) end,
        GetDebugId = function(self, scopeLength)
            if scopeLength == nil then scopeLength = 4 end
            if type(scopeLength) ~= "number" then error("number expected for scopeLength", 2) end
            local id = DEBUG_IDS[self]
            if scopeLength ~= scopeLength or math.abs(scopeLength) == math.huge or scopeLength < 1 then return id end
            local length = math.min(#debugScope, math.floor(scopeLength))
            return debugScope:sub(1, length) .. "_" .. id
        end,
        GetChildren = function(self)
            local out = {}
            for _, c in ipairs(rawget(self, "__children")) do table.insert(out, c) end
            return out
        end,
        GetDescendants = function(self)
            local out = {}
            local function walk(node)
                for _, c in ipairs(rawget(node, "__children")) do
                    table.insert(out, c)
                    walk(c)
                end
            end
            walk(self)
            return out
        end,
        QueryDescendants = queryDescendants,
        IsPropertyModified = isPropertyModified,
        ResetPropertyToDefault = resetPropertyToDefault,
        FindFirstChild = function(self, name, recursive)
            local kids = rawget(self, "__children")
            for _, c in ipairs(kids) do
                if rawget(c, "__props").Name == name then return c end
            end
            if recursive then
                for _, c in ipairs(rawget(self, "__children")) do
                    local hit = c:FindFirstChild(name, true)
                    if hit then return hit end
                end
            end
            return nil
        end,
        FindFirstChildOfClass = function(self, className)
            if type(className) ~= "string" then error("string expected for className", 2) end
            for _, c in ipairs(rawget(self, "__children")) do
                if rawget(c, "__class") == className then return c end
            end
            return nil
        end,
        FindFirstChildWhichIsA = function(self, className, recursive)
            if type(className) ~= "string" then error("string expected for className", 2) end
            for _, c in ipairs(rawget(self, "__children")) do
                if Instances.isA(c, className) then return c end
            end
            if recursive then
                for _, c in ipairs(rawget(self, "__children")) do
                    local found = c:FindFirstChildWhichIsA(className, true)
                    if found then return found end
                end
            end
            return nil
        end,
        FindFirstAncestor = function(self, name)
            if type(name) ~= "string" then error("string expected for name", 2) end
            local node = rawget(self, "__parent")
            while node do
                if rawget(node, "__props").Name == name then return node end
                node = rawget(node, "__parent")
            end
            return nil
        end,
        FindFirstAncestorOfClass = function(self, className)
            if type(className) ~= "string" then error("string expected for className", 2) end
            local node = rawget(self, "__parent")
            while node do
                if rawget(node, "__class") == className then return node end
                node = rawget(node, "__parent")
            end
            return nil
        end,
        FindFirstAncestorWhichIsA = function(self, className)
            if type(className) ~= "string" then error("string expected for className", 2) end
            local node = rawget(self, "__parent")
            while node do
                if Instances.isA(node, className) then return node end
                node = rawget(node, "__parent")
            end
            return nil
        end,
        GetParent = function(self) return rawget(self, "__parent") end,
        GetAttribute = function(self, name)
            local attrs = rawget(self, "__props").Attributes or {}
            return attrs[name]
        end,
        SetAttribute = function(self, name, value)
            if Instances.isInstance(value) then value = newHandle(value) end
            local props = rawget(self, "__props")
            local attrs = props.Attributes or {}
            props.Attributes = attrs
            local oldValue = attrs[name]
            if oldValue == value then return end
            attrs[name] = value
            local sigs = rawget(self, "__signals")
            local sig = sigs and sigs["Attr" .. tostring(name)]
            if sig then sig:Fire() end
            local changed = sigs and sigs.AttributeChanged
            if changed then changed:Fire(name) end
        end,
        GetAttributes = function(self)
            local attrs = rawget(self, "__props").Attributes or {}
            local copy = {}
            for k, v in pairs(attrs) do copy[k] = v end
            return copy
        end,
        GetChildren = function(self)
            local out = {}
            for _, c in ipairs(rawget(self, "__children")) do table.insert(out, c) end
            return out
        end,
        ClearAllChildren = function(self)
            for _, c in ipairs(table.clone(rawget(self, "__children"))) do destroyInstance(c) end
        end,
        Destroy = destroyInstance,
        Clone = function(self) return Instances.clone(self) end,
        GetPropertyChangedSignal = function(self, name)
            if type(name) ~= "string" then error("string expected for property", 2) end
            if name ~= "ClassName" and name ~= "Parent" and propertyType(self, name) == nil then
                error(name .. " is not a valid property of " .. rawget(self, "__class"), 2)
            end
            return signalFor(self, "Prop" .. name)
        end,
        GetAttributeChangedSignal = function(self, name) return signalFor(self, "Attr" .. name) end,
        WaitForChild = function(self, name, timeout)
            if type(name) ~= "string" then error("WaitForChild expects a string name", 2) end
            if timeout ~= nil and (type(timeout) ~= "number" or timeout ~= timeout) then
                error("WaitForChild expects a numeric timeout", 2)
            end
            local child = self:FindFirstChild(name)
            if child then return child end
            if WAIT_FOR_CHILD then return WAIT_FOR_CHILD(self, name, timeout) end
            return nil
        end,
    })

    
    
    
    
    
    local function defaultFor(valueType)
        local t = tostring(valueType or "Variant")
        if t == "bool" or t == "boolean" then return false end
        if t == "Content" then return Types.Content.none end
        if t == "string" or t == "ContentId" or t == "ProtectedString"
            or t == "BinaryString" or t == "SharedString" then return "" end
        if t == "int" or t == "int64" or t == "float" or t == "double"
            or t == "number" then return 0 end
        if t == "Vector2" then return Vector2.new(0, 0) end
        if t == "Vector3" then return Vector3.new(0, 0, 0) end
        if t == "Vector2int16" and Types.Vector2int16 then return Types.Vector2int16.new(0, 0) end
        if t == "Vector3int16" and Types.Vector3int16 then return Types.Vector3int16.new(0, 0, 0) end
        if t == "CFrame" then return CFrame.new(0, 0, 0) end
        if t == "Color3" then return Color3.new(0, 0, 0) end
        if t == "UDim" then return UDim.new(0, 0) end
        if t == "UDim2" then return UDim2.new(0, 0, 0, 0) end
        if t == "Rect" then return Rect.new(0, 0, 0, 0) end
        if t == "Ray" then return Ray.new(Vector3.new(), Vector3.new()) end
        if t == "NumberRange" and Types.NumberRange then return Types.NumberRange.new(0, 0) end
        if t == "BrickColor" then return BrickColor.new() end
        return nil
    end

    local function reflectedValue(value)
        if type(value) ~= "table" or type(value.__type) ~= "string" then return value end
        local t = value.__type
        if t == "EnumItem" then
            local enum = Enum[value.enum]
            return enum and enum[value.item] or nil
        elseif t == "Vector2" then return Vector2.new(value.x, value.y)
        elseif t == "Vector3" then return Vector3.new(value.x, value.y, value.z)
        elseif t == "Vector2int16" and Types.Vector2int16 then return Types.Vector2int16.new(value.x, value.y)
        elseif t == "Vector3int16" and Types.Vector3int16 then return Types.Vector3int16.new(value.x, value.y, value.z)
        elseif t == "Color3" then return Color3.new(value.r, value.g, value.b)
        elseif t == "UDim" then return UDim.new(value.scale, value.offset)
        elseif t == "UDim2" then return UDim2.new(value.xScale, value.xOffset, value.yScale, value.yOffset)
        elseif t == "CFrame" then return CFrame.new(table.unpack(value.values or {}))
        elseif t == "NumberRange" and Types.NumberRange then return Types.NumberRange.new(value.min, value.max)
        elseif t == "Rect" then return Rect.new(value.minX, value.minY, value.maxX, value.maxY)
        elseif t == "Ray" then
            return Ray.new(Vector3.new(value.ox, value.oy, value.oz), Vector3.new(value.dx, value.dy, value.dz))
        elseif t == "BrickColor" then
            return BrickColor.new(value.name, Color3.new(value.r, value.g, value.b))
        elseif t == "NumberSequence" and Types.NumberSequence then
            local points = {}
            for _, point in ipairs(value.keypoints or {}) do
                points[#points + 1] = Types.NumberSequenceKeypoint.new(point.time, point.value, point.envelope)
            end
            return Types.NumberSequence.new(points)
        elseif t == "ColorSequence" and Types.ColorSequence then
            local points = {}
            for _, point in ipairs(value.keypoints or {}) do
                points[#points + 1] = Types.ColorSequenceKeypoint.new(point.time, Color3.new(point.r, point.g, point.b))
            end
            return Types.ColorSequence.new(points)
        end
        return nil
    end

    if ApiClasses then
        for name, info in pairs(ApiClasses) do
            local targetName = name
            local super = info.super
            if super == "" or super == "<<<ROOT>>>" then super = nil end
            local cls = CLASSES[targetName]
            if not cls then cls = defineClass(targetName, super, {}, {}) end
            if not cls.super and super and super ~= targetName then cls.super = super end
            cls.events = cls.events or {}
            for eventName in pairs(info.events or {}) do cls.events[eventName] = true end
            for propName, valueType in pairs(info.props or {}) do
                if cls.props[propName] == nil then
                    local value = defaultFor(valueType)
                    if value ~= nil then cls.props[propName] = value end
                end
            end
            for methodName in pairs(info.methods or {}) do
                if cls.methods[methodName] == nil then
                    cls.methods[methodName] = function() return nil end
                end
            end
        end
    end

    
    
    
    if Reflection and Reflection.classes then
        for name, info in pairs(Reflection.classes) do
            if name ~= "Object" then
                local super = info.super
                if super == "" or super == "<<<ROOT>>>" then super = nil end
                local cls = CLASSES[name] or defineClass(name, super, {}, {})
                if super and super ~= name then cls.super = super end
                cls.creatable = info.creatable == true
                cls.service = info.service == true
                cls.reflectedProps = cls.reflectedProps or {}
                for propertyName, propertyInfo in pairs(info.properties or {}) do
                    cls.reflectedProps[propertyName] = propertyInfo
                    if cls.props[propertyName] == nil then
                        local fallback = defaultFor(propertyInfo.type)
                        if fallback ~= nil then cls.props[propertyName] = fallback end
                    end
                end
                for propertyName, encoded in pairs(info.defaults or {}) do
                    local value = reflectedValue(encoded)
                    if value ~= nil then cls.props[propertyName] = value end
                end
            end
        end
    end

    
    
    Instances.classRevision = (Instances.classRevision or 0) + 1

    
    
    
    if CLASSES.Decal then CLASSES.Decal.props.Shiny = 20 end

    local attachmentClass = CLASSES.Attachment
    if attachmentClass then
        attachmentClass.methods.GetAxis = function(self) return self.Axis end
        attachmentClass.methods.GetSecondaryAxis = function(self) return self.SecondaryAxis end
        attachmentClass.methods.SetAxis = function(self, value) self.Axis = value end
        attachmentClass.methods.SetSecondaryAxis = function(self, value) self.SecondaryAxis = value end
    end

    
    
    local function setMetadata(self, metadata)
        if type(metadata) ~= "table" then error("SetMetadata expects a table", 2) end
        rawset(self, "__metadata", table.clone(metadata))
    end
    local function getMetadata(self)
        return table.clone(rawget(self, "__metadata") or {})
    end
    for _, className in ipairs({ "DataStoreIncrementOptions", "DataStoreSetOptions" }) do
        defineClass(className, "Instance", {}, { SetMetadata = setMetadata, GetMetadata = getMetadata })
    end

    Instances.ReflectionVersion = Reflection and Reflection.version or nil
    Instances.getPropertyInfo = function(className, propertyName)
        for _, cls in ipairs(classChain(className)) do
            if cls.reflectedProps and cls.reflectedProps[propertyName] then
                return cls.reflectedProps[propertyName]
            end
        end
        return nil
    end

    
    Instances.classChain = classChain
    Instances.findMethod = findMethod
    Instances.defaultProps = defaultProps

    return Instances
end

return makeInstances
