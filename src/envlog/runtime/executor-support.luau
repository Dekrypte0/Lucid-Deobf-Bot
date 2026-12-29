-- Premium-only adaptation of the donor's support surface. All state belongs
-- to this analysis, including clipboard, input, GUI references and console.
local function installSupport(ctx, codecs)
    local G, Types, Instances, World = ctx.globals, ctx.types, ctx.instances, ctx.world
    local Trace, Dumper = ctx.trace, ctx.dumper
    local installed = {}
    local function define(name, fn, aliases)
        local wrapped = function(...)
            Trace.call("global", name, table.pack(...))
            return fn(...)
        end
        ctx.setGlobal(name, wrapped, true)
        installed[name] = wrapped
        for _, alias in ipairs(aliases or {}) do
            ctx.setGlobal(alias, wrapped, true)
            installed[alias] = wrapped
        end
        return wrapped
    end
    local function argument(name, index, value, expected)
        local actual = G.type(value)
        if actual ~= expected then
            error("invalid argument #" .. index .. " to '" .. name .. "' (" .. expected .. " expected, got " .. actual .. ")", 3)
        end
        return value
    end
    local function instance(name, value, class)
        local target = Instances.resolve(value)
        if not target then argument(name, 1, value, "Instance") end
        if class and not Instances.isA(target, class) then error(class .. " expected", 3) end
        return target
    end
    local function finite(name, index, value)
        argument(name, index, value, "number")
        if value ~= value or math.abs(value) == math.huge then error(name .. ": finite number expected", 3) end
        return value
    end
    local function stringArg(name, value, limit)
        argument(name, 1, value, "string")
        if #value > limit then error(name .. ": byte limit reached", 3) end
        return value
    end

    define("getproperties", function(value) return Instances.propertySnapshot(instance("getproperties", value), false) end,
        { "get_properties" })
    define("gethiddenproperties", function(value) return Instances.propertySnapshot(instance("gethiddenproperties", value), true) end)
    define("gethiddenproperty", function(value, key)
        return Instances.hiddenProperty(instance("gethiddenproperty", value), key)
    end, { "get_hidden_property" })
    define("sethiddenproperty", function(value, key, propertyValue)
        return Instances.setHiddenProperty(instance("sethiddenproperty", value), key, propertyValue)
    end, { "set_hidden_property" })
    define("isscriptable", function(value, key)
        return Instances.propertyScriptable(instance("isscriptable", value), key)
    end, { "is_scriptable" })
    define("setscriptable", function(value, key, state)
        return Instances.setPropertyScriptable(instance("setscriptable", value), key, state)
    end, { "set_scriptable" })
    define("getcallbackvalue", function(value, key)
        return Instances.callbackValue(instance("getcallbackvalue", value), key)
    end, { "get_callback_value" })

    local clipboard = ""
    define("setclipboard", function(value)
        clipboard = stringArg("setclipboard", value, 1048576)
        if Dumper then Trace.replay("setclipboard(" .. Dumper.serialize(value) .. ")") end
    end, { "toclipboard", "set_clipboard" })
    define("getclipboard", function() return clipboard end, { "get_clipboard" })
    local teleportQueue, teleportBytes = {}, 0
    define("queue_on_teleport", function(value)
        stringArg("queue_on_teleport", value, 1048576)
        if #teleportQueue >= 128 or teleportBytes + #value > 1048576 then error("Teleport queue limit reached", 2) end
        teleportQueue[#teleportQueue + 1], teleportBytes = value, teleportBytes + #value
        if Dumper then Trace.replay("queue_on_teleport(" .. Dumper.serialize(value) .. ")") end
    end, { "queueonteleport" })
    define("clear_teleport_queue", function() table.clear(teleportQueue); teleportBytes = 0 end,
        { "clearteleportqueue" })

    local hui
    define("gethui", function()
        if not hui or rawget(hui, "__destroyed") then
            hui = Instances.newInstance("ScreenGui", { Name = "ExecutorGui", ResetOnSpawn = false }, true)
            if Dumper then Dumper.register(hui, "gethui()", "ExecutorGui") end
        end
        local parent = rawget(hui, "__parent")
        if not parent or rawget(parent, "__destroyed") then
            local playerGui = World.localPlayer:FindFirstChildOfClass("PlayerGui")
            if not playerGui then
                playerGui = Instances.newInstance("PlayerGui", { Name = "PlayerGui" }, true)
                Instances.addChild(World.localPlayer, playerGui)
            end
            Instances.addChild(playerGui, hui)
        end
        return Instances.expose(hui)
    end, { "get_hidden_gui", "gethiddenui", "get_hidden_ui" })
    local protected = setmetatable({}, { __mode = "k" })
    define("protectgui", function(value)
        local gui = instance("protectgui", value, "LayerCollector")
        if not protected[gui] then
            local previous = { parent = rawget(gui, "__parent") }
            local root = Instances.resolve(installed.gethui())
            if gui == root then error("protectgui: cannot parent the GUI root to itself", 2) end
            gui.Parent = root
            protected[gui] = previous
        end
    end, { "protect_gui" })
    define("unprotectgui", function(value)
        local gui = instance("unprotectgui", value, "LayerCollector")
        local previous = protected[gui]
        if previous then
            protected[gui] = nil
            if not rawget(gui, "__destroyed") then gui.Parent = previous.parent end
        end
    end, { "unprotect_gui" })

    local function active(value)
        return not rawget(value, "__destroyed") and value:IsDescendantOf(World.workspace)
    end
    local function fire(owner, event, ...)
        Instances.fireSignal(Instances.signalFor(owner, event), ...)
    end
    define("fireclickdetector", function(value, distance, event)
        local detector = instance("fireclickdetector", value, "ClickDetector")
        if distance ~= nil then finite("fireclickdetector", 2, distance) end
        event = event or "MouseClick"
        if not ({ MouseClick = true, RightMouseClick = true, MouseHoverEnter = true, MouseHoverLeave = true })[event] then
            error("fireclickdetector: invalid event", 2)
        end
        if active(detector) then fire(detector, event, World.localPlayer) end
    end, { "fire_click_detector" })
    define("fireproximityprompt", function(value, duration, skip)
        local prompt = instance("fireproximityprompt", value, "ProximityPrompt")
        if duration ~= nil and finite("fireproximityprompt", 2, duration) < 0 then error("duration must be nonnegative", 2) end
        if skip ~= nil then argument("fireproximityprompt", 3, skip, "boolean") end
        if not active(prompt) or rawget(prompt, "__props").Enabled == false then return end
        fire(prompt, "PromptButtonHoldBegan", World.localPlayer)
        if not skip and (duration or prompt.HoldDuration or 0) > 0 then G.task.wait(duration or prompt.HoldDuration) end
        if active(prompt) and rawget(prompt, "__props").Enabled ~= false then fire(prompt, "Triggered", World.localPlayer) end
        if active(prompt) then fire(prompt, "PromptButtonHoldEnded", World.localPlayer) end
    end, { "fire_proximity_prompt" })
    local touching = setmetatable({}, { __mode = "k" })
    define("firetouchinterest", function(first, second, toggle)
        local a, b = instance("firetouchinterest", first, "BasePart"), instance("firetouchinterest", second, "BasePart")
        if toggle ~= 0 and toggle ~= 1 then error("firetouchinterest: toggle must be 0 or 1", 2) end
        if a == b or not active(a) or not active(b) or a.CanTouch == false or b.CanTouch == false then return end
        touching[a], touching[b] = touching[a] or setmetatable({}, { __mode = "k" }), touching[b] or setmetatable({}, { __mode = "k" })
        local began = toggle == 0
        if (touching[a][b] == true) == began then return end
        touching[a][b], touching[b][a] = began or nil, began or nil
        local event = began and "Touched" or "TouchEnded"
        fire(a, event, Instances.expose(b))
        fire(b, event, Instances.expose(a))
    end, { "fire_touch_interest" })

    local inputClass = Instances.getClass("UserInputService")
    local keys, buttons, lastInput = {}, {}, Types.Enum.UserInputType.None
    local Enum = Types.Enum
    local inputMethods = inputClass.methods
    inputMethods.GetMouseLocation = function() return Types.Vector2.new(World.mouse.__props.X, World.mouse.__props.Y) end
    inputMethods.GetLastInputType = function() return lastInput end
    inputMethods.IsKeyDown = function(_, key)
        if not Types.isA(key, "EnumItem") or key.EnumType ~= Enum.KeyCode then error("KeyCode expected", 2) end
        return keys[key] ~= nil
    end
    inputMethods.IsMouseButtonPressed = function(_, key)
        if not Types.isA(key, "EnumItem") or key.EnumType ~= Enum.UserInputType then error("UserInputType expected", 2) end
        return buttons[key] ~= nil
    end
    local function pressed(store)
        local result = {}
        for _, object in pairs(store) do result[#result + 1] = Instances.expose(object) end
        table.sort(result, function(a, b) return a.KeyCode.Value < b.KeyCode.Value end)
        return result
    end
    inputMethods.GetKeysPressed = function() return pressed(keys) end
    inputMethods.GetMouseButtonsPressed = function() return pressed(buttons) end
    local function inputObject(kind, key, state, delta)
        return Instances.newInstance("InputObject", { UserInputType = kind, KeyCode = key or Enum.KeyCode.Unknown,
            UserInputState = state, Position = Types.Vector3.new(World.mouse.__props.X, World.mouse.__props.Y, 0),
            Delta = delta or Types.Vector3.zero }, true)
    end
    local function emitInput(object, name)
        if lastInput ~= object.UserInputType then
            lastInput = object.UserInputType
            fire(World.userInputService, "LastInputTypeChanged", lastInput)
        end
        fire(World.userInputService, name, Instances.expose(object), false)
    end
    local windowsKeys = { [8] = "Backspace", [9] = "Tab", [13] = "Return", [16] = "LeftShift", [17] = "LeftControl",
        [18] = "LeftAlt", [27] = "Escape", [32] = "Space", [37] = "Left", [38] = "Up", [39] = "Right", [40] = "Down" }
    for index, name in ipairs({ "Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine" }) do
        windowsKeys[47 + index] = name
    end
    local function keycode(value)
        if Types.isA(value, "EnumItem") and value.EnumType == Enum.KeyCode then return value end
        if type(value) == "string" then
            local item = Enum.KeyCode[value]
            if item then return item end
        elseif type(value) == "number" and value % 1 == 0 then
            local name = windowsKeys[value] or (value >= 65 and value <= 90 and string.char(value))
                or (value >= 112 and value <= 123 and "F" .. tostring(value - 111))
            if name and Enum.KeyCode[name] then return Enum.KeyCode[name] end
        end
        error("valid keyboard key expected", 3)
    end
    local function keyState(value, down)
        local key = keycode(value)
        if (keys[key] ~= nil) == down then return end
        local object = keys[key] or inputObject(Enum.UserInputType.Keyboard, key, Enum.UserInputState.Begin)
        keys[key] = down and object or nil
        Instances.setInternalProperty(object, "UserInputState", down and Enum.UserInputState.Begin or Enum.UserInputState.End)
        emitInput(object, down and "InputBegan" or "InputEnded")
        fire(World.mouse, down and "KeyDown" or "KeyUp", key.Name:lower())
    end
    define("keypress", function(value) keyState(value, true) end)
    define("keyrelease", function(value) keyState(value, false) end)
    define("keytap", function(value) keyState(value, true); keyState(value, false) end)
    local function mouseButton(button, down)
        local kind = Enum.UserInputType["MouseButton" .. button]
        if (buttons[kind] ~= nil) == down then return end
        local object = buttons[kind] or inputObject(kind, nil, Enum.UserInputState.Begin)
        buttons[kind] = down and object or nil
        Instances.setInternalProperty(object, "UserInputState", down and Enum.UserInputState.Begin or Enum.UserInputState.End)
        emitInput(object, down and "InputBegan" or "InputEnded")
        fire(World.mouse, "Button" .. button .. (down and "Down" or "Up"))
    end
    for _, button in ipairs({ 1, 2 }) do
        define("mouse" .. button .. "press", function() mouseButton(button, true) end)
        define("mouse" .. button .. "release", function() mouseButton(button, false) end)
        define("mouse" .. button .. "click", function() mouseButton(button, true); mouseButton(button, false) end)
    end
    local function move(x, y, relative)
        x, y = finite("mousemove", 1, x), finite("mousemove", 2, y)
        local props = World.mouse.__props
        if relative then x, y = props.X + x, props.Y + y end
        finite("mousemove", 1, x); finite("mousemove", 2, y)
        local delta = Types.Vector3.new(x - props.X, y - props.Y, 0)
        props.X, props.Y = x, y
        emitInput(inputObject(Enum.UserInputType.MouseMovement, nil, Enum.UserInputState.Change, delta), "InputChanged")
        fire(World.mouse, "Move")
    end
    define("mousemoveabs", function(x, y) move(x, y, false) end)
    define("mousemoverel", function(x, y) move(x, y, true) end)
    define("mousescroll", function(value)
        value = finite("mousescroll", 1, value)
        emitInput(inputObject(Enum.UserInputType.MouseWheel, nil, Enum.UserInputState.Change, Types.Vector3.new(0, 0, value)), "InputChanged")
        if value ~= 0 then fire(World.mouse, value > 0 and "WheelForward" or "WheelBackward") end
    end)
    define("isrbxactive", function() return true end, { "isgameactive", "iswindowactive" })

    local fps = 60
    define("setfpscap", function(value)
        value = finite("setfpscap", 1, value)
        if value < 0 then error("fps cap must be nonnegative", 2) end
        fps = value == 0 and 10000 or value
    end)
    define("getfpscap", function() return fps end, { "getfpsmax" })
    local console = { open = false, title = "", lines = {}, bytes = 0 }
    define("rconsolecreate", function() console.open = true end, { "consolecreate" })
    define("rconsoledestroy", function() console.open = false; table.clear(console.lines); console.bytes = 0 end, { "consoledestroy" })
    define("rconsoleclear", function() table.clear(console.lines); console.bytes = 0 end, { "consoleclear" })
    define("rconsolesettitle", function(value) console.title = stringArg("rconsolesettitle", value, 1024) end,
        { "rconsolename", "consolesettitle" })
    define("rconsoleprint", function(value)
        stringArg("rconsoleprint", value, 65536)
        if console.bytes + #value > 1048576 or #console.lines >= 2048 then error("Console output limit reached", 2) end
        console.lines[#console.lines + 1], console.bytes = value, console.bytes + #value
        Trace.output("console", value, table.pack(value))
    end, { "consoleprint", "rconsoleinfo", "rconsolewarn", "rconsoleerr" })

    local crypt = { base64encode = codecs.base64encode, base64decode = codecs.base64decode }
    crypt.base64 = { encode = codecs.base64encode, decode = codecs.base64decode }
    crypt.hash = function(value, algorithm)
        algorithm = algorithm or "sha256"
        argument("hash", 2, algorithm, "string")
        if algorithm:lower():gsub("-", "") ~= "sha256" then error("hash: unsupported algorithm '" .. algorithm .. "'", 2) end
        return codecs.sha256(value)
    end
    for name, value in pairs(crypt) do if type(value) == "function" then ctx.registerNative(value, name, true) end end
    ctx.setGlobal("crypt", table.freeze(crypt))
    ctx.setGlobal("base64", table.freeze(crypt.base64))
    for _, name in ipairs({ "base64encode", "base64decode", "lz4compress", "lz4decompress" }) do
        define(name, codecs[name], name == "base64encode" and { "base64_encode" } or name == "base64decode" and { "base64_decode" } or nil)
    end

    define("getscriptclosure", function(value)
        local scriptValue = instance("getscriptclosure", value, "LuaSourceContainer")
        local source = rawget(scriptValue, "__props").Source
        if type(source) ~= "string" or source == "" then
            Trace.limit("script-source", 0, nil, "Script source unavailable (offline): " .. scriptValue.Name)
            error("Script source unavailable (offline)", 2)
        end
        local fn, message = G.loadstring(source, "=" .. scriptValue.Name)
        if not fn then error(message, 2) end
        local env = setmetatable({ script = Instances.expose(scriptValue) }, { __index = ctx.environment })
        ctx.registerEnvironment(env)
        setfenv(fn, env)
        return fn
    end, { "getscriptfunction", "get_script_closure" })
    define("getscripthash", function(value)
        local scriptValue = instance("getscripthash", value, "LuaSourceContainer")
        local source = rawget(scriptValue, "__props").Source
        if type(source) ~= "string" or source == "" then
            Trace.limit("script-source", 0, nil, "Script source unavailable (offline): " .. scriptValue.Name)
            error("Script source unavailable (offline)", 2)
        end
        return codecs.sha256(source)
    end)
    local renv
    define("getrenv", function()
        if not renv then
            renv = {}
            for name, value in pairs(G) do
                if not ctx.isExecutor(value) and not installed[name] and name ~= "crypt" and name ~= "cache"
                    and name ~= "base64" and name ~= "http" then renv[name] = value end
            end
            setmetatable(renv, nil)
        end
        return renv
    end)
    for alias, name in pairs({ getidentity = "getthreadidentity", getthreadcontext = "getthreadidentity",
        get_thread_identity = "getthreadidentity", setidentity = "setthreadidentity", setthreadcontext = "setthreadidentity",
        set_thread_identity = "setthreadidentity", hookfunc = "hookfunction", replaceclosure = "hookfunction",
        is_synapse_function = "isexecutorclosure", checkclosure = "isexecutorclosure", isourclosure = "isexecutorclosure",
        getregistry = "getreg", get_registry = "getreg", get_script_env = "getsenv", get_script_environment = "getsenv",
        get_loaded_modules = "getloadedmodules", get_scripts = "getscripts", get_running_scripts = "getrunningscripts",
        clonereference = "cloneref", invalidatecache = "cache.invalidate", iscached = "cache.iscached",
        cache_invalidate = "cache.invalidate", cache_iscached = "cache.iscached", cache_replace = "cache.replace" }) do
        local owner, key = name:match("^([^%.]+)%.(.+)$")
        ctx.setGlobal(alias, owner and G[owner][key] or G[name], true)
    end
    ctx.setGlobal("http", table.freeze({ request = G.request }))
    return function()
        if #teleportQueue > 0 then Trace.note("Teleport queue contains " .. #teleportQueue .. " source(s); no teleport occurs in this offline run") end
    end
end
return installSupport
