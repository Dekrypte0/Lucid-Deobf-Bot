local function makeModules(Instances, World, Trace, Config, environment, registerEnvironment)
    local cache = {}
    local identities, nextIdentity = setmetatable({}, { __mode = "k" }), 0
    local mapped = setmetatable({}, { __mode = "k" })
    local environments, loaded = {}, {}
    local function child(parent, name)
        for _, value in ipairs(rawget(parent, "__children")) do
            if rawget(value, "__props").Name == name then return value end
        end
        return nil
    end
    local paths = {}
    for path in pairs(Config.moduleMap or {}) do paths[#paths + 1] = path end
    table.sort(paths)
    for _, path in ipairs(paths) do
        local parts = string.split(path, "/")
        local parent, first = World.game, 1
        if parts[1] == "script" then parent, first = environment.script, 2 end
        for index = first, #parts do
            local name = parts[index]
            local node = child(parent, name)
            if not node then
                node = Instances.newInstance(index == #parts and "ModuleScript" or "Folder", { Name = name }, true)
                Instances.addChild(parent, node)
            end
            parent = node
        end
        if rawget(parent, "__class") ~= "ModuleScript" then
            error("Module source map collides with an existing non-module: " .. path, 0)
        end
        mapped[parent] = true
    end

    local function modulePath(module)
        local parts, current = {}, module
        for _ = 1, 33 do
            if current == World.game then return table.concat(parts, "/") end
            if current == environment.script then
                table.insert(parts, 1, "script")
                return table.concat(parts, "/")
            end
            if not current then return nil end
            local name = rawget(current, "__props").Name
            if type(name) ~= "string" or not name:match("^[%a_][%w_%-]*$") then return nil end
            table.insert(parts, 1, name)
            current = rawget(current, "__parent")
        end
        return nil
    end
    local function state(path, value, origin, attempt, module)
        Trace.moduleState(path, value, origin, attempt, identities[module])
    end
    local function requireModule(module)
        Trace.call("global", "require", table.pack(module))
        module = Instances.resolve(module)
        if not module or rawget(module, "__class") ~= "ModuleScript" then
            error("Attempted to call require with invalid argument(s).", 2)
        end
        if not identities[module] then nextIdentity += 1; identities[module] = nextIdentity end
        local path = modulePath(module) or ("Detached/ModuleScript" .. tostring(identities[module]))
        local entry = cache[module]
        if entry then
            state(path, entry.state == "loaded" and "cached" or entry.state == "loading" and "waiting" or "failed", entry.origin, true, module)
            while entry.state == "loading" do
                local co = coroutine.running()
                if not coroutine.isyieldable() then error("Module loading requires a yieldable thread", 2) end
                entry.waiters[co] = true
                Instances.suspendThread(co, "module")
                coroutine.yield()
            end
            if entry.state == "failed" then error(entry.error, 0) end
            return entry.value
        end
        local source = rawget(module, "__props").Source
        local origin = "instance-source"
        local livePath = modulePath(module)
        if mapped[module] and (source == nil or source == "") then
            source = livePath and Config.moduleMap[livePath] or nil
            origin = "source-map"
        end
        if type(source) ~= "string" or (source == "" and not mapped[module]) then
            state(path, "missing", nil, true, module)
            Trace.limit("module-source", 0, nil, "Module source unavailable (offline): " .. path)
            error("Module source unavailable (offline): " .. path, 2)
        end
        entry = { state = "loading", origin = origin, waiters = {} }
        cache[module] = entry
        state(path, "loading", origin, true, module)
        local result
        if #source > 4194304 then
            Trace.limit("module-bytes", 4194304, #source)
            result = table.pack(false, "Module source byte limit reached")
        else
            local compilerSource = source:sub(1, 3) == "\239\187\191" and source:sub(4) or source
            local fn, err = loadstring(compilerSource, "@" .. path)
            Trace.payload({ name = "@" .. path, bytes = #source, origin = origin, moduleId = identities[module],
                source = Config.capturePayloadSource and source or nil, compiled = fn ~= nil, compileError = err,
                compilerBytes = #compilerSource, normalization = compilerSource ~= source and "utf8-bom" or nil })
            if fn then
                local env = setmetatable({ script = module }, { __index = environment })
                environments[module] = env
                registerEnvironment(env)
                setfenv(fn, env)
                result = table.pack(pcall(fn))
            else
                result = table.pack(false, err)
            end
        end
        if result[1] and (result.n ~= 2 or result[2] == nil) then
            result = table.pack(false, "Module code did not return exactly one value")
        end
        if result[1] then
            entry.state, entry.value = "loaded", result[2]
            loaded[#loaded + 1] = module
        else entry.state, entry.error = "failed", result[2] end
        state(path, entry.state, origin, false, module)
        for co in pairs(entry.waiters) do Instances.wakeThread(co, { n = 0 }) end
        entry.waiters = {}
        if entry.state == "failed" then error(entry.error, 0) end
        return entry.value
    end
    return requireModule, {
        environment = function(module) return environments[Instances.resolve(module)] end,
        loaded = function() return table.clone(loaded) end,
    }
end

return makeModules
