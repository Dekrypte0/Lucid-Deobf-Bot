






local function makeWorld(Types, Instances, Trace, Path2D, ImportedServiceNames, Reflection, Config, makeSpatial, measureText)
    local Vector3, CFrame, Color3 = Types.Vector3, Types.CFrame, Types.Color3
    local Enum, UDim2, Rect = Types.Enum, Types.UDim2, Types.Rect
    local Ray = Types.Ray

    local World = {}
    local serviceNames = {}
    local playerProfile = Config and Config.playerIdentity
    local function httpGet(url, requireResponse)
        if type(url) ~= "string" then error("HTTP URL must be a string", 2) end
        if #url > 8192 then error("HTTP URL exceeds the 8192-byte limit", 2) end
        if Config and Config.httpResolver then return Config.httpResolver({Url=url, Method="GET"}).Body end
        local body = Config and Config.httpMap and Config.httpMap[url]
        Trace.httpRequest(url, body ~= nil)
        if body ~= nil then return body end
        if url:find("docs.sunc.io/api/mini.json", 1, true) then
            return { getscriptclosure = "getscriptclosure creates and returns a Luau function closure from the compiled bytecode of a Script, LocalScript, or ModuleScript." }
        end
        if requireResponse or (Config and Config.requireHttpResponses) then
            Trace.limit("http-response", 0, 0, "No mapped response for " .. url .. "; the remote stage is not covered")
            error("HTTP response unavailable: " .. url, 0)
        end
        return ""
    end
    World.httpGet = httpGet
    local new = Instances.newInstance
    local signalFor = Instances.signalFor
    local function isType(value, name)
        local mt = getmetatable(value)
        return type(mt) == "table" and mt.__type == name
    end

    
    local function define(name, super, props, methods)
        local exact = Reflection and Reflection.classes and Reflection.classes[name]
        local defaults = exact and exact.defaults or nil
        if defaults and props then
            local additions = {}
            for key, value in pairs(props) do
                
                
                
                if defaults[key] == nil then additions[key] = value end
            end
            props = additions
        end
        Instances.defineClass(name, super, props, methods)
    end

    define("ServiceProvider", "Instance", {}, {})
    define("SessionCheckService", "Instance", { Name = "SessionCheckService" }, {})
    local function serviceName(value)
        if type(value) ~= "string" then error("string expected for service name", 3) end
        return value:match("^[^%z]*")
    end
    define("DataModel", "ServiceProvider", {
        Name = "Game",
        
        PlaceId = 1283947581,
        PlaceVersion = 42,
        GameId = 982347165,
        CreatorId = 3714820693,
        CreatorType = Enum.CreatorType.User,
        JobId = "00000000-0000-0000-0000-000000000000",
        Genre = Enum.Genre.All,
        GameSettings = nil,
        Workspace = nil,
        HttpGetEnabled = true,
        HttpEnabled = true,
    }, {
        GetService = function(self, name)
            name = serviceName(name)
            if name == "CoreGui" then return nil end
            local svc = World.services[name]
            if not serviceNames[name] and not svc then
                error("'" .. tostring(name) .. "' is not a valid Service name", 0)
            end
            return svc or World.createService(name)
        end,
        GetFullName = function(self) return "Game" end,
        FindService = function(self, name)
            name = serviceName(name)
            if name == "CoreGui" then return nil end
            local service = World.services[name]
            if not serviceNames[name] and not service then error("'" .. tostring(name) .. "' is not a valid Service name", 0) end
            return service
        end,
        GetObjects = function() return {} end,
        LoadAsset = function(self, id) return nil end,
        IsLoaded = function(self) return true end,
        OpenScreenshotsFolder = function(self)
            error("The current thread cannot call 'OpenScreenshotsFolder' (lacking capability RobloxScript)", 2)
        end,
        HttpGetAsync = function(self, url)
            return httpGet(url)
        end,
        HttpGet = function(self, url)
            return httpGet(url)
        end,
        HttpPost = function(self, url, body, contentType)
            if not Config.httpResolver then error("HTTP POST response unavailable", 0) end
            return Config.httpResolver({Url=url, Method="POST", Body=body,
                Headers={["content-type"]=contentType or "application/json"}}).Body
        end,
        HttpPostAsync = function(self, url, body, contentType)
            if not Config.httpResolver then error("HTTP POST response unavailable", 0) end
            return Config.httpResolver({Url=url, Method="POST", Body=body,
                Headers={["content-type"]=contentType or "application/json"}}).Body
        end,
    })

    define("Service", "Instance", {}, {})

    local materialOverrides = setmetatable({}, { __mode = "k" })
    local function materialArgument(material)
        if Types.valueType(material) ~= "EnumItem" or material.EnumType ~= Enum.Material then
            error("Enum.Material expected", 3)
        end
        return material.Name
    end
    define("MaterialService", "Service", {}, {
        GetBaseMaterialOverride = function(self, material)
            local key = materialArgument(material)
            local overrides = materialOverrides[self]
            return overrides and overrides[key] or ""
        end,
        SetBaseMaterialOverride = function(self, material, name)
            local key = materialArgument(material)
            if type(name) ~= "string" then error("string expected for material variant", 2) end
            local overrides = materialOverrides[self]
            if not overrides then overrides = {}; materialOverrides[self] = overrides end
            overrides[key] = name ~= "" and name or nil
        end,
    })

    define("Players", "Service", {
        Name = "Players",
        LocalPlayer = nil,
        CharacterAutoLoads = true,
        MaxPlayers = 0,
        NumPlayers = 1,
        PreferredPlayers = 1,
        RespawnTime = 5,
        BubbleChat = false,
    }, {
        GetPlayers = function(self)
            local out = {}
            if World.localPlayer then table.insert(out, World.localPlayer) end
            return out
        end,
        GetPlayerFromCharacter = function(self, character)
            if World.localPlayer and World.localPlayer.__props.Character == character then
                return World.localPlayer
            end
            return nil
        end,
        GetPlayerByUserId = function(self, id)
            if World.localPlayer and World.localPlayer.__props.UserId == id then
                return World.localPlayer
            end
            return nil
        end,
        GetNameFromUserIdAsync = function(self, id)
            if playerProfile then
                if id == playerProfile.userId then return playerProfile.userName end
                error("UserId is unavailable in the configured player profile", 2)
            end
            return "Player" .. tostring(id)
        end,
        GetUserIdFromNameAsync = function(self, name)
            if playerProfile then
                if type(name) == "string" and string.lower(name) == string.lower(playerProfile.userName) then return playerProfile.userId end
                error("Username is unavailable in the configured player profile", 2)
            end
            return 1
        end,
    })

    define("Player", "Instance", {
        Name = "Player",
        DisplayName = "Player",
        UserId = 1,
        Team = nil,
        Character = nil,
        CharacterAppearanceId = 0,
        AccountAge = 365,
        MembershipType = Enum.MembershipType.None,
        JoinData = nil,
        FollowUserId = 0,
        Neutral = false,
        ChatPriority = 0,
    }, {
        LoadCharacter = function(self) end,
        GetMouse = function(self) return World.mouse end,
        RequestFriendship = function(self, id) end,
    })

    local logHistory = {}
    define("LogService", "Service", {}, {
        GetLogHistory = function(self)
            local history = {}
            for i, entry in ipairs(logHistory) do history[i] = table.clone(entry) end
            return history
        end,
        ClearOutput = function(self) table.clear(logHistory) end,
    })
    
    
    
    local outputQueue, publishing = {}, false
    World.publishOutput = function(message, messageType, timestamp)
        table.insert(logHistory, { message = message, messageType = messageType, timestamp = timestamp })
        if #logHistory > 1000 then table.remove(logHistory, 1) end
        table.insert(outputQueue, { message, messageType })
        if publishing then return end
        publishing = true
        
        local dispatched = 0
        while #outputQueue > 0 and dispatched < 1000 do
            local entry = table.remove(outputQueue, 1)
            Instances.fireSignal(signalFor(World.services.LogService, "MessageOut"), entry[1], entry[2])
            dispatched += 1
        end
        if #outputQueue > 0 then
            table.clear(outputQueue)
            Trace.limit("log-output-recursion", 1000, timestamp, "LogService callbacks generated unbounded nested output; remaining notifications omitted")
        end
        publishing = false
    end

    define("Mouse", "Instance", {
        X = 0, Y = 0, Position = Vector3.new(0, 0, 0),
        Target = nil, Hit = nil, Icon = "",
        ViewSizeX = 1920, ViewSizeY = 1080,
        Origin = CFrame.new(0, 10, 20),
        UnitRay = Ray.new(Vector3.new(0, 10, 20), Vector3.new(0, 0, -1)),
        TargetFilter = nil,
    }, {})

    define("Camera", "Instance", {
        FieldOfView = 70,
        NearPlaneZ = 0.5,
        FarPlaneZ = 100000,
        Focus = nil,
        CFrame = CFrame.new(0, 0, 0),
        ViewportSize = Types.Vector2.new(1280, 720),
    }, {
        GetLargestCutoffDistance = function(self, ...)
            if select("#", ...) ~= 0 then error("invalid argument to 'GetLargestCutoffDistance'", 0) end
            return 0
        end,
        GetPartsObscuringTarget = function(self, points, ignore)
            if type(points) ~= "table" or type(ignore) ~= "table" then
                error("invalid argument to 'GetPartsObscuringTarget'", 0)
            end
            return {}
        end,
        Interpolate = function(self, ...)
            if select("#", ...) ~= 3 then error("invalid argument to 'Interpolate'", 0) end
            local target, focus, duration = ...
            if not isType(target, "CFrame") or not isType(focus, "CFrame") or type(duration) ~= "number" then
                error("invalid argument to 'Interpolate'", 0)
            end
        end,
        PanUnits = function(self, value)
            if not isType(value, "Vector2") then error("invalid argument to 'PanUnits'", 0) end
        end,
        SetCameraPanMode = function(self, mode)
            if type(mode) ~= "table" or mode.EnumType ~= Enum.CameraPanMode then
                error("invalid argument to 'SetCameraPanMode'", 0)
            end
        end,
        SetRoll = function(self, value)
            if type(value) ~= "number" then error("invalid argument to 'SetRoll'", 0) end
        end,
        TiltUnits = function(self, value)
            if not isType(value, "Vector2") then error("invalid argument to 'TiltUnits'", 0) end
        end,
        ScreenPointToRay = function(self, x, y, ...)
            local extraCount = select("#", ...)
            local depth = ...
            if extraCount > 1 or type(x) ~= "number" or type(y) ~= "number"
                or (extraCount == 1 and type(depth) ~= "number") then
                error("invalid argument to 'ScreenPointToRay'", 0)
            end
            return Ray.new(Vector3.new(), Vector3.new(0, 0, -1))
        end,
        ViewportPointToRay = function(self, x, y, ...)
            local extraCount = select("#", ...)
            local depth = ...
            if extraCount > 1 or type(x) ~= "number" or type(y) ~= "number"
                or (extraCount == 1 and type(depth) ~= "number") then
                error("invalid argument to 'ViewportPointToRay'", 0)
            end
            return Ray.new(Vector3.new(), Vector3.new(0, 0, -1))
        end,
        WorldToScreenPoint = function(self, point)
            if not isType(point, "Vector3") then error("invalid argument to 'WorldToScreenPoint'", 0) end
            return Vector3.new(0, 0, 0), true
        end,
        WorldToViewportPoint = function(self, point)
            if not isType(point, "Vector3") then error("invalid argument to 'WorldToViewportPoint'", 0) end
            return Vector3.new(0, 0, 0), true
        end,
        ZoomToExtents = function(self, model, size)
            if not Instances.isA(model, "Model") or not isType(size, "Vector3") then
                error("invalid argument to 'ZoomToExtents'", 0)
            end
        end,
        GetMouseLocation = function(self)
            return Types.Vector2.new(World.mouse.__props.X, World.mouse.__props.Y)
        end,
        FocusOn = function(self) end,
    })

    define("BasePart", "PVInstance", {}, {
        PivotTo = function(self, target)
            if not isType(target, "CFrame") then error("CFrame expected", 2) end
            Instances.setInternalProperty(self, "CFrame", target * (self.__props.PivotOffset or CFrame.identity):Inverse())
        end,
        GetPivot = function(self) return self.__props.CFrame * (self.__props.PivotOffset or CFrame.identity) end,
    })
    define("Part", "Instance", {
        Name = "Part",
        Position = Vector3.new(0, 0, 0),
        Size = Vector3.new(4, 1, 2),
        CFrame = CFrame.new(0, 0, 0),
        Anchored = false,
        CanCollide = true,
        Transparency = 0,
        Color = Color3.new(1, 1, 1),
        Material = Enum.Material.Plastic,
        Shape = Enum.PartType.Block,
        AssemblyMass = math.huge,
        TopSurface = Enum.SurfaceType.Studs,
        BottomSurface = Enum.SurfaceType.Inlet,
    }, {
        Touched = nil,
        ApplyImpulse = function(self) end,
        SetNetworkOwner = function(self) end,
        IsGrounded = function(self) return true end,
    })

    define("WorldRoot", "Model", {}, makeSpatial(Types, Instances, Trace))
    local workspaceProps = {
        Name = "Workspace",
        Gravity = 196.2,
        CurrentCamera = nil,
        DistributedGameTime = 0,
        FallenPartsDestroyHeight = -500,
        GlobalGravity = 196.2,
        PhysicsSteppingMethod = nil,
        PrimalPhysicsSolver = nil,
    }
    define("Workspace", "Service", workspaceProps, {
        JoinToOutsiders = function(self, parts) end,
        UnjoinFromOutsiders = function(self, parts) end,
        GetNumAwakeParts = function()
            return 0
        end,
        GetPhysicsThrottling = function()
            return false
        end,
        GetRealPhysicsFPS = function()
            return 60
        end,
        GetServerTimeNow = function()
            return os.time()
        end,
        GetPartsInRegion = function(self, r, o) return {} end,
        FindPartsInRegion = function(self, r, o) return {} end,
    })

    local function getMinutesAfterMidnight(self) return self.ClockTime * 60 end
    local function setMinutesAfterMidnight(self, minutes)
        if type(minutes) ~= "number" or minutes ~= minutes or math.abs(minutes) == math.huge then
            error("finite number expected for minutes", 2)
        end
        Instances.setInternalProperty(self, "ClockTime", (minutes % 1440) / 60)
    end
    define("Lighting", "Service", {
        Name = "Lighting",
        Brightness = 2,
        ClockTime = 12,
        Ambient = Color3.new(0, 0, 0),
        OutdoorAmbient = Color3.new(0, 0, 0),
        GlobalShadows = true,
        FogStart = 0,
        FogEnd = 100000,
        EnvironmentDiffuseScale = 1,
        EnvironmentSpecularScale = 1,
        Technology = nil,
    }, {
        GetMoonPhase = function() return 0.75 end,
        GetMinutesAfterMidnight = getMinutesAfterMidnight,
        getMinutesAfterMidnight = getMinutesAfterMidnight,
        SetMinutesAfterMidnight = setMinutesAfterMidnight,
        setMinutesAfterMidnight = setMinutesAfterMidnight,
    })

    local memoryStores = setmetatable({}, { __mode = "k" })
    local function storageKey(key)
        if type(key) ~= "string" then error("string expected for storage key", 3) end
    end
    local function storageValue(value)
        if value == nil then return "" end
        if type(value) ~= "string" then error("string expected for storage value", 3) end
        return value
    end
    define("MemStorageService", "Service", {}, {
        GetItem = function(self, key, defaultValue)
            storageKey(key)
            defaultValue = storageValue(defaultValue)
            local store = memoryStores[self]
            local value = store and store[key]
            return value ~= nil and value or defaultValue
        end,
        SetItem = function(self, key, value)
            storageKey(key)
            value = storageValue(value)
            local store = memoryStores[self]
            if not store then store = {}; memoryStores[self] = store end
            store[key] = value
        end,
        HasItem = function(self, key)
            storageKey(key)
            local store = memoryStores[self]
            return store ~= nil and store[key] ~= nil
        end,
        RemoveItem = function(self, key)
            storageKey(key)
            local store = memoryStores[self]
            if not store or store[key] == nil then return false end
            store[key] = nil
            return true
        end,
    })

    define("RunService", "Service", {
        Name = "RunService",
        IsPlayer = true,
        CurrentCamera = nil,
    }, {
        IsRunning = function(self) return true end,
        IsClient = function(self) return true end,
        IsServer = function(self) return false end,
        IsStudio = function(self) return false end,
        IsEdit = function(self) return false end,
        BindToRenderStep = function(self) end,
        UnbindFromRenderStep = function(self) end,
        SetPostSimulationEnabled = function(self) end,
        GetServiceVersion = function(self) return "0.0.0" end,
    })

    local guidCounter = 0
    define("HttpService", "Service", { Name = "HttpService" }, {
        GetAsync = function(self, url, _, headers)
            if not Config.httpResolver then return httpGet(url, true) end
            local response = Config.httpResolver({Url=url, Method="GET", Headers=headers})
            if not response.Success then error("HTTP GET request rejected", 0) end
            return response.Body
        end,
        PostAsync = function(self, url, body, contentType, _, headers)
            if not Config.httpResolver then error("HTTP POST response unavailable", 0) end
            local name = tostring(contentType or "ApplicationJson"):match("[^.]+$")
            local mime = ({ApplicationJson="application/json", ApplicationXml="application/xml", TextPlain="text/plain",
                TextXml="text/xml", ApplicationUrlEncoded="application/x-www-form-urlencoded"})[name]
            local merged = table.clone(headers or {})
            merged["content-type"] = mime or "application/json"
            local response = Config.httpResolver({Url=url, Method="POST", Body=body, Headers=merged})
            if not response.Success then error("HTTP POST request rejected", 0) end
            return response.Body
        end,
        RequestAsync = function(self, options)
            if not Config.httpResolver then error("HTTP request response unavailable", 0) end
            return Config.httpResolver(options)
        end,
        Request = function(self) return true, "", "" end,
        Get = function(self) return true, "", "" end,
        Post = function(self) return true, "", "" end,
        GenerateGUID = function(self, wrapped)
            guidCounter += 1
            local value = string.format("%08x-%04x-%04x-%04x-%012x", guidCounter, 0, 0, 0, guidCounter)
            if wrapped then return "{" .. value .. "}" end
            return value
        end,
        UrlEncode = function(self, s)
            return (tostring(s):gsub("[^%w%-%._~]", function(c)
                return string.format("%%%02X", string.byte(c))
            end))
        end,
        JSONEncode = function(self, v) return Trace.jsonEncode(v) end,
        JSONDecode = function(self, s) return Trace.jsonDecode(s) end,
    })

    local function easing(alpha, style, direction)
        if type(alpha) ~= "number" or not isType(style, "EnumItem") or style.EnumType ~= Enum.EasingStyle
            or not isType(direction, "EnumItem") or direction.EnumType ~= Enum.EasingDirection then
            error("invalid arguments to TweenService:GetValue", 2)
        end
        local name = style.Name
        if name == "Bezier" or name == "Spring" then error("unsupported easing style: " .. name, 2) end
        local x = math.clamp(alpha, 0, 1)
        local function bounceOut(t)
            if t < 1 / 2.75 then return 7.5625 * t * t
            elseif t < 2 / 2.75 then t -= 1.5 / 2.75; return 7.5625 * t * t + 0.75
            elseif t < 2.5 / 2.75 then t -= 2.25 / 2.75; return 7.5625 * t * t + 0.9375
            else t -= 2.625 / 2.75; return 7.5625 * t * t + 0.984375 end
        end
        local function base(t)
            if t == 0 or t == 1 then return t end
            if name == "Linear" then return t
            elseif name == "Quad" then return t * t
            elseif name == "Cubic" then return t ^ 3
            elseif name == "Quart" then return t ^ 4
            elseif name == "Quint" then return t ^ 5
            elseif name == "Sine" then return 1 - math.cos(t * math.pi / 2)
            elseif name == "Exponential" then return 2 ^ (10 * t - 10)
            elseif name == "Circular" then return 1 - math.sqrt(1 - t * t)
            elseif name == "Back" then return t * t * (2.70158 * t - 1.70158)
            elseif name == "Bounce" then return 1 - bounceOut(1 - t)
            elseif name == "Elastic" then return -2 ^ (10 * t - 10) * math.sin((t * 10 - 10.75) * 2 * math.pi / 3) end
            error("unsupported easing style: " .. name, 2)
        end
        if direction == Enum.EasingDirection.In then return base(x)
        elseif direction == Enum.EasingDirection.Out then return 1 - base(1 - x)
        elseif x < 0.5 then return base(x * 2) / 2
        else return 1 - base(2 - x * 2) / 2 end
    end
    local function interpolate(a, b, alpha)
        if alpha == 0 then return a elseif alpha == 1 then return b end
        if type(a) == "number" then return a + (b - a) * alpha end
        if isType(a, "UDim") then return Types.UDim.new(a.Scale + (b.Scale - a.Scale) * alpha, a.Offset + (b.Offset - a.Offset) * alpha) end
        if isType(a, "UDim2") then
            local x, y = interpolate(a.X, b.X, alpha), interpolate(a.Y, b.Y, alpha)
            return UDim2.new(x.Scale, x.Offset, y.Scale, y.Offset)
        end
        return a:Lerp(b, alpha)
    end
    local tweenClock, activeTweens = 0, {}
    local function tweenState(tween, state)
        local old = tween.__props.PlaybackState
        tween.__props.PlaybackState = state
        if old ~= state then Instances.propertyChanged(tween, "PlaybackState", state) end
    end
    local function updateTween(tween)
        local data = tween.__tween
        if tween.__destroyed or data.target.__destroyed then activeTweens[tween] = nil; return end
        local info = data.info
        local elapsed = math.max(0, tweenClock - data.started)
        local time, delay = math.max(0, info.Time), math.max(0, info.DelayTime)
        local cycle = delay + time * (info.Reverses and 2 or 1)
        local count = info.RepeatCount < 0 and math.huge or info.RepeatCount + 1
        local done = count ~= math.huge and elapsed >= cycle * count
        local within = cycle == 0 and 0 or elapsed % cycle
        local alpha
        if done then alpha = info.Reverses and 0 or 1
        elseif within < delay then tweenState(tween, Enum.PlaybackState.Delayed); return
        elseif time == 0 then alpha = info.Reverses and 0 or 1
        else
            local progress = (within - delay) / time
            alpha = progress > 1 and 2 - progress or progress
        end
        tweenState(tween, Enum.PlaybackState.Playing)
        local value = easing(alpha, info.EasingStyle or Enum.EasingStyle.Quad, info.EasingDirection or Enum.EasingDirection.Out)
        for key, goal in pairs(data.goals) do
            Instances.setInternalProperty(data.target, key, interpolate(data.starts[key], goal, value))
        end
        if done and activeTweens[tween] then
            activeTweens[tween] = nil
            tweenState(tween, Enum.PlaybackState.Completed)
            Instances.fireSignal(signalFor(tween, "Completed"), Enum.PlaybackState.Completed)
        end
    end
    local function cancelTween(tween)
        if not tween.__tween then return end
        local previous = tween.__props.PlaybackState
        activeTweens[tween] = nil
        tween.__tween.paused = nil
        tweenState(tween, Enum.PlaybackState.Cancelled)
        if previous == Enum.PlaybackState.Playing or previous == Enum.PlaybackState.Delayed or previous == Enum.PlaybackState.Paused then
            Instances.fireSignal(signalFor(tween, "Completed"), Enum.PlaybackState.Cancelled)
        end
    end
    define("TweenService", "Service", { Name = "TweenService" }, {
        GetValue = function(_, ...) return easing(...) end,
        Create = function(self, instance, info, goals)
            if type(instance) ~= "table" or not rawget(instance, "__class") or not isType(info, "TweenInfo")
                or type(goals) ~= "table" then error("invalid arguments to TweenService:Create", 2) end
            local copied = {}
            for key, value in pairs(goals) do
                local initial = instance.__props[key]
                local _, message = Instances.validateProperty(instance, key, value)
                if message then error(message, 2) end
                if not (type(initial) == "number" and type(value) == "number") then
                    local supported = false
                    for _, kind in ipairs({ "Vector2", "Vector3", "Color3", "UDim", "UDim2", "CFrame" }) do
                        if isType(initial, kind) and isType(value, kind) then supported = true; break end
                    end
                    if not supported then error("unsupported tween property: " .. tostring(key), 2) end
                end
                copied[key] = value
            end
            local tween = new("Tween")
            tween.__props.Instance, tween.__props.TweenInfo = instance, info
            tween.__props.PlaybackState = Enum.PlaybackState.Begin
            tween.__tween = { target = instance, info = info, goals = copied }
            return tween
        end,
    })
    define("Tween", "Instance", { Name = "Tween" }, {
        Play = function(self)
            local data = self.__tween
            if not data or activeTweens[self] then return end
            for other in pairs(table.clone(activeTweens)) do
                if other.__tween.target == data.target then
                    for key in pairs(data.goals) do if other.__tween.goals[key] ~= nil then cancelTween(other); break end end
                end
            end
            if data.paused then data.started = tweenClock - data.paused; data.paused = nil
            else
                data.starts = {}
                for key in pairs(data.goals) do data.starts[key] = data.target.__props[key] end
                data.started = tweenClock
            end
            activeTweens[self] = true
            updateTween(self)
        end,
        Pause = function(self)
            if activeTweens[self] then
                self.__tween.paused = tweenClock - self.__tween.started
                activeTweens[self] = nil
                tweenState(self, Enum.PlaybackState.Paused)
            end
        end,
        Cancel = cancelTween,
    })
    World.hasPendingWork = function() return next(activeTweens) ~= nil end
    World.step = function(now)
        tweenClock = now
        for tween in pairs(table.clone(activeTweens)) do if activeTweens[tween] then updateTween(tween) end end
    end

    define("UserInputService", "Service", { Name = "UserInputService" }, {
        
        GetConnectedGamepads = function() return {} end,
        CreateVirtualInput = function()
            return {
                SendTextInput = function(_, text)
                    local box = World.focusedTextBox
                    if box then box.Text = tostring(text) end
                end,
            }
        end,
        GetFocusedTextBox = function(self) return World.focusedTextBox end,
        SetNavigationGamepad = function(self, gamepad, enabled)
            self.__navigationGamepads = self.__navigationGamepads or {}
            if enabled then self.__navigationGamepads[gamepad] = true else self.__navigationGamepads[gamepad] = nil end
        end,
        GetNavigationGamepads = function(self)
            local out = {}
            for gamepad in pairs(self.__navigationGamepads or {}) do table.insert(out, gamepad) end
            return out
        end,
        TouchEnabled = false,
        KeyboardEnabled = true,
        MouseEnabled = true,
        MouseBehavior = Enum.MouseBehavior.Default,
        GetDeviceType = function(self) return Enum.DeviceType.None end,
        GetLastInputType = function(self) return Enum.UserInputType.None end,
        GetMouseLocation = function(self) return Types.Vector2.new(0, 0) end,
        TouchPosition = Types.Vector2.new(0, 0),
    })

    define("GuiService", "Service", { Name = "GuiService" }, {
        IsTenFootInterface = function() return false end,
        GetGuiInset = function(self) return Types.Vector2.new(0, 36), Types.Vector2.zero end,
        IsHudHidden = false,
        TopbarInset = Types.Vector2.new(0, 36),
        MenuIsOpen = false,
    })

    define("TextService", "Service", { Name = "TextService" }, {
        GetTextSize = function(self, text, size, font, bounds)
            return measureText(text, size, font, bounds)
        end,
        FilterStringAsync = function(self, text, from)
            return { GetNonChatStringForBroadcastAsync = function() return tostring(text) end }
        end,
        GetFontSize = function(self, f) return 14 end,
    })

    local function copyActionInfo(info)
        if not info then return nil end
        local out = table.clone(info)
        out.inputTypes = table.clone(info.inputTypes)
        return out
    end
    local function bindAction(self, name, callback, touch, priority, ...)
        if type(name) ~= "string" or type(callback) ~= "function" or type(touch) ~= "boolean"
            or type(priority) ~= "number" then error("invalid arguments to BindAction", 2) end
        self.__actions = self.__actions or {}
        self.__actionOrder = (self.__actionOrder or 0) + 1
        self.__actions[name] = { callback = callback, info = { stackOrder = self.__actionOrder,
            priorityLevel = priority, createTouchButton = touch, inputTypes = { ... } } }
    end
    local function actionField(self, name, key, value)
        local action = (self.__actions or {})[name]
        if action then action.info[key] = value end
    end
    define("ContextActionService", "Service", { Name = "ContextActionService" }, {
        BindAction = function(self, name, callback, touch, ...) bindAction(self, name, callback, touch, 2000, ...) end,
        BindActionAtPriority = bindAction,
        UnbindAction = function(self, name) if self.__actions then self.__actions[name] = nil end end,
        UnbindAllActions = function(self) self.__actions = {} end,
        GetBoundActionInfo = function(self, name)
            local action = (self.__actions or {})[name]
            return action and copyActionInfo(action.info) or nil
        end,
        GetAllBoundActionInfo = function(self)
            local out = {}
            for name, action in pairs(self.__actions or {}) do out[name] = copyActionInfo(action.info) end
            return out
        end,
        SetTitle = function(self, name, value) actionField(self, name, "title", value) end,
        SetDescription = function(self, name, value) actionField(self, name, "description", value) end,
        SetImage = function(self, name, value) actionField(self, name, "image", value) end,
        GetCurrentLocalToolIcon = function()
            local character = World.localPlayer and World.localPlayer.__props.Character
            for _, child in ipairs(character and character.__children or {}) do
                if Instances.isA(child, "Tool") then return child.__props.TextureId end
            end
            return nil
        end,
    })

    local function inDataModel(inst)
        return inst == World.game or Instances.isAncestorOf(inst, World.game)
    end
    define("CollectionService", "Service", { Name = "CollectionService" }, {
        AddTag = function(_, inst, tag) Instances.addTag(inst, tag) end,
        RemoveTag = function(_, inst, tag) Instances.removeTag(inst, tag) end,
        HasTag = function(_, inst, tag) return Instances.hasTag(inst, tag) end,
        GetTags = function(_, inst) return Instances.getTags(inst) end,
        GetTagged = function(_, tag)
            local out = {}
            for _, inst in ipairs(Instances.all()) do
                if inDataModel(inst) and Instances.hasTag(inst, tag) then out[#out + 1] = inst end
            end
            return out
        end,
        GetAllTags = function()
            local tags, out = {}, {}
            for _, inst in ipairs(Instances.all()) do
                if inDataModel(inst) then
                    for _, tag in ipairs(Instances.getTags(inst)) do tags[tag] = true end
                end
            end
            for tag in pairs(tags) do out[#out + 1] = tag end
            return out
        end,
        GetInstanceAddedSignal = function(self, tag) return signalFor(self, "TagAdded:" .. tag) end,
        GetInstanceRemovedSignal = function(self, tag) return signalFor(self, "TagRemoved:" .. tag) end,
    })
    Instances.setTagChangeHandler(function(inst, tag, added)
        local service = World.services and World.services.CollectionService
        if service and inDataModel(inst) then
            Instances.fireSignal(signalFor(service, (added and "TagAdded:" or "TagRemoved:") .. tag), inst)
        end
    end)
    Instances.setTreeChangeHandler(function(nodes, oldParent, newParent)
        if not World.game then return end
        local wasIn, nowIn = oldParent and inDataModel(oldParent) or false, newParent and inDataModel(newParent) or false
        if wasIn == nowIn then return end
        local service = World.services.CollectionService
        for _, inst in ipairs(nodes) do
            for _, tag in ipairs(Instances.getTags(inst)) do
                Instances.fireSignal(signalFor(service, (nowIn and "TagAdded:" or "TagRemoved:") .. tag), inst)
            end
        end
    end)

    define("GuiBase", "Instance", { Name = "GuiBase" }, {})
    define("GuiBase2d", "GuiBase", { Name = "GuiBase2d" }, {})
    define("LayerCollector", "GuiBase2d", { Name = "LayerCollector" }, {})
    define("GuiObject", "GuiBase2d", {
        Name = "GuiObject",
        Visible = true,
        Position = UDim2.new(0, 0, 0, 0),
        Size = UDim2.new(0, 100, 0, 100),
        AnchorPoint = Types.Vector2.new(0, 0),
        BackgroundColor3 = Color3.new(1, 1, 1),
        BackgroundTransparency = 0,
        BorderSizePixel = 0,
        ZIndex = 1,
        Rotation = 0,
        ClipsDescendants = false,
    }, {})

    define("Frame", "GuiObject", { Name = "Frame" }, {})
    define("TextLabel", "GuiObject", {
        Name = "TextLabel",
        Text = "",
        TextSize = 14,
        TextColor3 = Color3.new(0, 0, 0),
        TextTransparency = 0,
        TextXAlignment = Enum.TextXAlignment.Left,
        TextYAlignment = Enum.TextYAlignment.Center,
        Font = Enum.Font.SourceSans,
        RichText = false,
        TextWrapped = false,
    }, {})
    define("GuiButton", "GuiObject", { Name = "GuiButton", AutoButtonColor = true, Modal = false, Selected = false }, {})
    define("TextButton", "GuiButton", {
        Name = "TextButton", Text = "", TextSize = 14,
        TextColor3 = Color3.new(0, 0, 0), TextTransparency = 0,
        TextXAlignment = Enum.TextXAlignment.Left,
        TextYAlignment = Enum.TextYAlignment.Center,
        Font = Enum.Font.SourceSans, RichText = false, TextWrapped = false,
    }, {})
    define("TextBox", "TextLabel", { Name = "TextBox", Text = "", PlaceholderText = "", ClearTextOnFocus = true }, {
        CaptureFocus = function(self) World.focusedTextBox = self end,
        ReleaseFocus = function(self) if World.focusedTextBox == self then World.focusedTextBox = nil end end,
    })
    define("ImageLabel", "GuiObject", { Name = "ImageLabel", Image = "", ImageColor3 = Color3.new(1, 1, 1) }, {})
    define("ImageButton", "GuiButton", { Name = "ImageButton", Image = "", ImageColor3 = Color3.new(1, 1, 1) }, {})
    define("ScrollingFrame", "GuiObject", { Name = "ScrollingFrame", ScrollBarThickness = 8, CanvasSize = UDim2.new(0, 0, 0, 0) }, {})
    define("UIListLayout", "Instance", { Name = "UIListLayout", Padding = Types.UDim.new(0, 0), FillDirection = Enum.FillDirection.Vertical, SortOrder = Enum.SortOrder.LayoutOrder }, {})
    define("UIPadding", "Instance", { Name = "UIPadding", PaddingTop = Types.UDim.new(0, 0), PaddingBottom = Types.UDim.new(0, 0), PaddingLeft = Types.UDim.new(0, 0), PaddingRight = Types.UDim.new(0, 0) }, {})
    define("UICorner", "Instance", { Name = "UICorner", CornerRadius = Types.UDim.new(0, 8) }, {})
    define("UIStroke", "Instance", { Name = "UIStroke", Color = Color3.new(0, 0, 0), Thickness = 1, Transparency = 0 }, {})
    define("UITextSizeConstraint", "Instance", { Name = "UITextSizeConstraint", MaxTextSize = 100, MinTextSize = 1 }, {})
    define("ScreenGui", "LayerCollector", {
        Name = "ScreenGui",
        Enabled = true,
        ResetOnSpawn = true,
        ZIndexBehavior = Enum.ZIndexBehavior.Sibling,
        DisplayOrder = 0,
        IgnoreGuiInset = false,
    }, {})
    define("BillboardGui", "ScreenGui", { Name = "BillboardGui", AlwaysOnTop = false, Size = UDim2.new(0, 100, 0, 100) }, {})
    define("SurfaceGui", "LayerCollector", { Name = "SurfaceGui", CanvasSize = Types.Vector2.new(128, 128), AlwaysOnTop = false }, {})
    
    define("PlayerGui", "LayerCollector", { Name = "PlayerGui", ResetPlayerGuiOnSpawn = true }, {})    define("Folder", "Instance", { Name = "Folder" }, {})
    define("Tool", "Instance", { Name = "Tool", GripPos = Vector3.new(0, 0, 0) }, {})
    define("Trail", "Instance", { Name = "Trail", Lifetime = 2 }, {})
    define("ParticleEmitter", "Instance", { Name = "ParticleEmitter", Lifetime = "5 10 " }, {})
    define("Configuration", "Instance", { Name = "Configuration" }, {})
    local function partPivot(part)
        return part.__props.CFrame * (part.__props.PivotOffset or CFrame.identity)
    end
    local function modelParts(model)
        local out = {}
        local function walk(node)
            for _, child in ipairs(node.__children) do
                if Instances.isA(child, "BasePart") then out[#out + 1] = child end
                walk(child)
            end
        end
        walk(model)
        return out
    end
    local function modelBounds(model)
        local primary = model.__props.PrimaryPart
        local basis = primary and partPivot(primary).Rotation or CFrame.identity
        local lo, hi
        for _, part in ipairs(modelParts(model)) do
                local half = part.__props.Size / 2
                for _, x in ipairs({ -1, 1 }) do for _, y in ipairs({ -1, 1 }) do for _, z in ipairs({ -1, 1 }) do
                    local p = basis:PointToObjectSpace(part.__props.CFrame:PointToWorldSpace(Vector3.new(half.X * x, half.Y * y, half.Z * z)))
                    lo = lo and Vector3.new(math.min(lo.X, p.X), math.min(lo.Y, p.Y), math.min(lo.Z, p.Z)) or p
                    hi = hi and Vector3.new(math.max(hi.X, p.X), math.max(hi.Y, p.Y), math.max(hi.Z, p.Z)) or p
                end end end
        end
        if not lo then return model.__modelPivot or model.__props.WorldPivot or CFrame.identity, Vector3.zero end
        return basis * CFrame.new((lo + hi) / 2), hi - lo
    end
    local function modelPivot(model)
        local primary = model.__props.PrimaryPart
        if primary then return partPivot(primary) end
        if model.__modelPivot then return model.__modelPivot end
        local cf = modelBounds(model)
        return cf
    end
    define("Model", "Instance", { Name = "Model" }, {
        GetPivot = modelPivot,
        GetBoundingBox = modelBounds,
        GetExtentsSize = function(self) local _, size = modelBounds(self); return size end,
        PivotTo = function(self, target)
            if not isType(target, "CFrame") then error("CFrame expected", 2) end
            local delta = target * modelPivot(self):Inverse()
            for _, part in ipairs(modelParts(self)) do
                Instances.setInternalProperty(part, "CFrame", delta * part.__props.CFrame)
            end
            self.__modelPivot = target
            self.__props.WorldPivot = target
        end,
    })
    define("Humanoid", "Instance", {
        Name = "Humanoid",
        Health = 100,
        MaxHealth = 100,
        WalkSpeed = 16,
        JumpPower = 50,
        JumpHeight = 7.2,
        Sit = false,
        PlatformStand = false,
        AutoRotate = true,
        BreakJointsOnDeath = true,
        RigType = Enum.HumanoidRigType.R15,
        RootPart = nil,
        MoveDirection = Vector3.new(0, 0, 0),
    }, {
        TakeDamage = function(self, amount) self.__props.Health = math.max(0, self.__props.Health - (amount or 0)) end,
        ChangeState = function(self) end,
        MoveTo = function(self, target) end,
        SetStateEnabled = function(self) end,
        GetState = function(self) return Enum.HumanoidStateType.Flying end,
        FindFirstProperty = function(self, name)
            return ({ FlightSpeed = true, HoverHeight = true, FlightEnabled = true, FlyEnabled = true })[name]
        end,
    })

    define("ControllerPartSensor", "Instance", { Name = "ControllerPartSensor", SensedPart = nil, SearchDistance = 0, SensorMode = Enum.SensorMode.Floor }, {})
    define("MarkerCurve", "Instance", { Name = "MarkerCurve", Length = 0 }, {
        InsertMarkerAtTime = function(self, time, value)
            self.__markers = self.__markers or {}
            for _, marker in ipairs(self.__markers) do
                if marker.Time == time then marker.Value = value return end
            end
            table.insert(self.__markers, { Time = time, Value = value })
            self.__props.Length = #self.__markers
        end,
        GetMarkerAtIndex = function(self, index) return (self.__markers or {})[index] end,
        GetMarkers = function(self) return self.__markers or {} end,
    })
    define("LocalizationTable", "Instance", { Name = "LocalizationTable" }, {
        SetEntries = function(self, entries) self.__entries = entries end,
        SetEntryContext = function(self, key, source, oldContext, newContext)
            for _, entry in ipairs(self.__entries or {}) do
                if entry.Key == key and entry.Source == source and entry.Context == oldContext then entry.Context = newContext end
            end
        end,
        GetEntries = function(self) return self.__entries or {} end,
    })
    define("HumanoidRigDescription", "Instance", { Name = "HumanoidRigDescription" }, {
        GetR6JointNames = function() return { "Root", "Neck", "LeftShoulder", "RightShoulder", "LeftHip", "RightHip" } end,
        GetR15JointNames = function() return { "Root", "Waist", "Neck", "LeftShoulder", "LeftElbow", "LeftWrist", "RightShoulder", "RightElbow", "RightWrist", "LeftHip", "LeftKnee", "LeftAnkle", "RightHip", "RightKnee", "RightAnkle" } end,
    })
    define("GeometryService", "Service", { Name = "GeometryService" }, {
        GenerateFragmentSites = function() return { { Position = Vector3.new(0, 0, 0) } } end,
    })
    define("AnimationClipProvider", "Service", { Name = "AnimationClipProvider" }, {
        GetAnimationNodeTypes = function()
            local nodeType = Enum.AnimationNodeType
            return { nodeType.OverNode, nodeType.ClipNode }
        end,
        GetAnimationNodeDefinition = function(self, kind) return { Name = kind, Type = kind } end,
    })
    define("UserService", "Service", { Name = "UserService" }, {
        GetUserInfosByUserIdsAsync = function(self, ids)
            local out = {}
            for _, id in ipairs(ids or {}) do
                out[#out + 1] = { Id = id, Username = "User" .. tostring(id), DisplayName = "User" .. tostring(id), HasVerifiedBadge = false }
            end
            return out
        end,
        GetUserFromGlobalUserIdAsync = function(self, id)
            return { Id = id, Username = "User" .. tostring(id), DisplayName = "User" .. tostring(id) }
        end,
    })
    local function worldToCell(self, position)
        if Types.valueType(position) ~= "Vector3" and type(position) ~= "vector" then error("Vector3 expected", 2) end
        return Vector3.new(math.floor(position.X / 4), math.floor(position.Y / 4), math.floor(position.Z / 4))
    end
    local function cellToWorld(x, y, z, offset)
        if type(x) ~= "number" or type(y) ~= "number" or type(z) ~= "number" then error("number expected", 3) end
        return Vector3.new(math.floor(x) * 4 + offset, math.floor(y) * 4 + offset, math.floor(z) * 4 + offset)
    end
    define("Terrain", "Part", { Name = "Terrain" }, {
        WorldToCell = worldToCell,
        CellCenterToWorld = function(self, x, y, z) return cellToWorld(x, y, z, 2) end,
        CellCornerToWorld = function(self, x, y, z) return cellToWorld(x, y, z, 0) end,
        ReadVoxels = function(self, region, resolution)
            if Types.valueType(region) ~= "Region3" then error("Region3 expected", 2) end
            if type(resolution) ~= "number" or resolution <= 0 or resolution ~= resolution
                or math.abs(resolution) == math.huge then error("positive finite resolution expected", 2) end
            local size = region.Size
            local sx, sy, sz = math.ceil(size.X / resolution), math.ceil(size.Y / resolution), math.ceil(size.Z / resolution)
            if sx < 0 or sy < 0 or sz < 0 or sx * sy * sz > 100000 then
                error("ReadVoxels region exceeds the 100000-cell simulation limit", 2)
            end
            local materials = { Size = Vector3.new(sx, sy, sz) }
            local occupancies = { Size = Vector3.new(sx, sy, sz) }
            for x = 1, sx do
                materials[x], occupancies[x] = {}, {}
                for y = 1, sy do
                    materials[x][y], occupancies[x][y] = {}, {}
                    for z = 1, sz do
                        materials[x][y][z], occupancies[x][y][z] = Enum.Material.Air, 0
                    end
                end
            end
            return materials, occupancies
        end,
    })
    define("SoundService", "Service", { Name = "SoundService", DistanceFactor = 3.33 }, {
        GetListener = function() error('ClassName is not a valid member of "Enum.ListenerType.Camera"', 2) end,
    })

    define("BindableEvent", "Instance", { Name = "BindableEvent" }, {
        Fire = function(self, ...) Instances.fireSignal(signalFor(self, "Event"), ...) end,
    })
    define("BindableFunction", "Instance", { Name = "BindableFunction" }, {
        Invoke = function(self, ...)
            while type(self.__props.OnInvoke) ~= "function" do signalFor(self, "CallbackOnInvoke"):Wait() end
            return self.__props.OnInvoke(...)
        end,
    })
    define("RemoteEvent", "Instance", { Name = "RemoteEvent" }, {
        FireServer = function(self, ...) end,
        FireClient = function(self, ...) end,
        OnServerEvent = nil,
        OnClientEvent = nil,
    })
    define("RemoteFunction", "Instance", { Name = "RemoteFunction" }, {
        InvokeServer = function(self) end,
    })
    define("StringValue", "Instance", { Name = "StringValue", Value = "" }, {})
    define("IntValue", "Instance", { Name = "IntValue", Value = 0 }, {})
    define("NumberValue", "Instance", { Name = "NumberValue", Value = 0 }, {})
    define("BoolValue", "Instance", { Name = "BoolValue", Value = false }, {})
    define("ObjectValue", "Instance", { Name = "ObjectValue", Value = nil }, {})
    define("Vector3Value", "Instance", { Name = "Vector3Value", Value = Vector3.new(0, 0, 0) }, {})
    define("CFrameValue", "Instance", { Name = "CFrameValue", Value = CFrame.new(0, 0, 0) }, {})
    define("BrickColorValue", "Instance", { Name = "BrickColorValue", Value = Types.BrickColor.new() }, {})
    define("Script", "Instance", { Name = "Script", Disabled = false, RunContext = "Server" }, {})
    define("LocalScript", "Script", { Name = "LocalScript", RunContext = "Client" }, {})
    define("ModuleScript", "Script", { Name = "ModuleScript" }, {})
    define("StarterPlayer", "Service", { Name = "StarterPlayer" }, {})
    local coreGuiStates = setmetatable({}, { __mode = "k" })
    local function coreGuiArgument(item)
        if Types.valueType(item) ~= "EnumItem" or item.EnumType ~= Enum.CoreGuiType then
            error("Enum.CoreGuiType expected", 3)
        end
    end
    define("StarterGui", "Service", { Name = "StarterGui" }, {
        GetCoreGuiEnabled = function(self, item)
            coreGuiArgument(item)
            local state = coreGuiStates[self]
            if not state then return true end
            if item == Enum.CoreGuiType.All then
                for _, enabled in pairs(state) do if not enabled then return false end end
                return true
            end
            return state[item.Name] ~= false
        end,
        SetCoreGuiEnabled = function(self, item, enabled)
            coreGuiArgument(item)
            if type(enabled) ~= "boolean" then error("boolean expected for enabled", 2) end
            local state = coreGuiStates[self]
            if not state then state = {}; coreGuiStates[self] = state end
            if item == Enum.CoreGuiType.All then
                for _, child in ipairs(Enum.CoreGuiType:GetEnumItems()) do
                    if child ~= item then state[child.Name] = enabled end
                end
            else
                state[item.Name] = enabled
            end
        end,
        GetCore = function(self, name)
            if type(name) ~= "string" then error("GetCore expects a string", 2) end
            if name ~= "DevConsoleVisible" then
                error("GetCore: " .. name .. " has not been registered by the CoreScripts", 2)
            end
            return rawget(self, "__devConsoleVisible") == true
        end,
        SetCore = function(self, name, value)
            if type(name) ~= "string" then error("SetCore expects a string", 2) end
            if name ~= "DevConsoleVisible" then
                error("SetCore: " .. name .. " has not been registered by the CoreScripts", 2)
            end
            if type(value) ~= "boolean" then error("DevConsoleVisible must be a boolean", 2) end
            rawset(self, "__devConsoleVisible", value)
        end,
    })
    define("StarterPack", "Service", { Name = "StarterPack" }, {})
    define("ServerScriptService", "Service", { Name = "ServerScriptService" }, {})
    define("ServerStorage", "Service", { Name = "ServerStorage" }, {})
    define("ReplicatedStorage", "Service", { Name = "ReplicatedStorage" }, {})
    define("ReplicatedFirst", "Service", { Name = "ReplicatedFirst" }, {})
    define("SoundService", "Service", { Name = "SoundService" }, {})
    define("Teams", "Service", { Name = "Teams" }, {})
    define("TeleportService", "Service", { Name = "TeleportService" }, {})
    local function getProductInfo(self, assetId, infoType)
        if type(assetId) ~= "number" or assetId ~= assetId or assetId < 1
            or assetId > 9007199254740991 or assetId % 1 ~= 0 then
            error("Positive integer assetId expected", 2)
        end
        if infoType ~= nil and (Types.valueType(infoType) ~= "EnumItem" or infoType.EnumType ~= Enum.InfoType) then
            error("InfoType expected", 2)
        end
        if infoType ~= nil and infoType ~= Enum.InfoType.Asset then
            Trace.limit("service-response", 0, 0, "Marketplace product metadata is unavailable for " .. tostring(infoType))
            error("Marketplace product metadata response unavailable", 0)
        end
        local body = httpGet("https://economy.roblox.com/v2/assets/" .. string.format("%.0f", assetId) .. "/details", true)
        local result = type(body) == "string" and Trace.jsonDecode(body) or body
        if type(result) ~= "table" or next(result) == nil then
            error("Invalid Marketplace product metadata response", 0)
        end
        return result
    end
    define("MarketplaceService", "Service", { Name = "MarketplaceService" }, {
        GetProductInfo = getProductInfo,
        GetProductInfoAsync = getProductInfo,
    })
    define("InsertService", "Service", { Name = "InsertService" }, {})
    define("PolicyService", "Service", { Name = "PolicyService" }, {})
    define("SettingsService", "Service", { Name = "SettingsService" }, {})
    define("LocalizationService", "Service", { Name = "LocalizationService" }, {})
    define("SocialService", "Service", { Name = "SocialService" }, {})
    define("Sound", "Instance", { Name = "Sound", Volume = 1, Playing = false, SoundId = "" }, {})
    define("PathfindingService", "Service", { Name = "PathfindingService" }, {
        CreatePath = function(self, agent)
            local p = new("Path")
            p.__props.Agent = agent
            p.__props.Status = "NotStarted"
            return p
        end,
    })
    define("Path", "Instance", { Name = "Path", Status = "NotStarted" }, {
        ComputeAsync = function(self) self.__props.Status = "Success" end,
    })
    define("PathWaypoint", "Instance", { Name = "PathWaypoint", Position = Vector3.new(0, 0, 0), Action = Enum.PathfindingAction.Walk }, {})

    
    
    define("Path2DControlPoint", "Instance", {
        Name = "Path2DControlPoint",
        Position = UDim2.new(0, 0, 0, 0),
        LeftTangent = UDim2.new(0, 0, 0, 0),
        RightTangent = UDim2.new(0, 0, 0, 0),
    }, {})

    define("Path2D", "GuiBase", {
        Name = "Path2D",
        Closed = false,
        Color3 = Color3.new(1, 1, 1),
        Thickness = 1,
        Visible = true,
        ZIndex = 1,
    }, {
        GetMaxControlPoints = function(self) return 100 end,
        GetControlPoints = function(self)
            local out = {}
            for _, cp in ipairs(self.__p2dPoints or {}) do table.insert(out, cp) end
            return out
        end,
        GetControlPoint = function(self, index)
            return (self.__p2dPoints or {})[index]
        end,
        SetControlPoints = function(self, points)
            local list = {}
            if type(points) == "table" then
                for i, cp in ipairs(points) do list[i] = cp end
            end
            self.__p2dPoints = list
            self.__p2dSegs = nil
            self.__p2dDirty = true
            
            if Path2D and Path2D.decodePayload then
                local ok, results, nums = pcall(Path2D.decodePayload, self)
                if ok and results and #results > 0 then
                    Trace.path2d(Instances.fullName(self), #nums, results)
                end
            end
            return nil
        end,
        InsertControlPoint = function(self, index, point)
            self.__p2dPoints = self.__p2dPoints or {}
            table.insert(self.__p2dPoints, index or (#self.__p2dPoints + 1), point)
            self.__p2dDirty = true
            return nil
        end,
        UpdateControlPoint = function(self, index, point)
            self.__p2dPoints = self.__p2dPoints or {}
            if self.__p2dPoints[index] then
                self.__p2dPoints[index] = point
            end
            self.__p2dDirty = true
            return nil
        end,
        RemoveControlPoint = function(self, index)
            self.__p2dPoints = self.__p2dPoints or {}
            table.remove(self.__p2dPoints, index)
            self.__p2dDirty = true
            return nil
        end,
        GetLength = function(self) return Path2D.length(self) end,
        GetBoundingRect = function(self) return Path2D.boundingRect(self) end,
        GetPositionOnCurve = function(self, t) return Path2D.positionOnCurve(self, t) end,
        GetTangentOnCurve = function(self, t) return Path2D.tangentOnCurve(self, t) end,
        GetPositionOnCurveArcLength = function(self, t) return Path2D.positionOnCurveArcLength(self, t) end,
        GetTangentOnCurveArcLength = function(self, t) return Path2D.tangentOnCurveArcLength(self, t) end,
    })

    
    World.services = {}

    local function registerService(name, className)
        local svc = new(className, { Name = name })
        World.services[name] = svc
        return svc
    end

    local game = new("DataModel", { Name = "Game" })
    if Config and type(Config.placeId) == "number" and Config.placeId > 0 then
        game.__props.PlaceId = Config.placeId
    end
    World.game = game
    World.services.Game = game

    
    
    local DEFAULT_SERVICE_NAMES = {
        "Players", "Workspace", "Lighting", "ReplicatedStorage",
        "ReplicatedFirst", "ServerScriptService", "ServerStorage", "StarterGui",
        "StarterPack", "StarterPlayer", "RunService", "HttpService",
        "TweenService", "UserInputService", "GuiService", "TextService",
        "ContextActionService", "Teams", "TeleportService",
        "MarketplaceService", "InsertService", "PolicyService",
        "SettingsService", "LocalizationService", "SocialService",
        "SoundService", "PathfindingService", "Debris", "Chat",
        "ScriptContext", "StudioService", "WebData", "DataStoreService",
        "MemoryStoreService", "MessagingService", "PromptsService",
        "TextChatService", "TextFilterService", "ToolboxService", "UACService",
        "VideoCaptureService", "VirtualInputManager", "WeakRefService",
        "AssetService", "AudioService", "BadgeService", "ContentService",
        "CreatorStoreService", "ExperienceService", "GameSettingsService",
        "GeometryService", "GridService", "LogService", "NotificationService",
        "OAuthService", "PlayerDataService", "ProductService",
        "PublishService", "RemoteFunctionService", "RuntimeService",
        "ScriptEditorService", "SearchService", "SelectionService",
        "SpeechService", "StickerService", "ThemeService", "TimerService",
        "UserGameSettingsService", "VideoService", "ViewportService",
        "WorkbenchService", "WorkspaceProperties",
    }

    for _, list in ipairs({ DEFAULT_SERVICE_NAMES, ImportedServiceNames or {} }) do
        for _, name in ipairs(list) do
            serviceNames[name] = true
        end
    end
    for name, info in pairs((Reflection and Reflection.classes) or {}) do
        if info.service then serviceNames[name] = true end
    end

    World.createService = function(name)
        local svc = registerService(name, Instances.hasClass(name) and name or "Service")
        Instances.addChild(game, svc)
        return svc
    end
    for _, name in ipairs(DEFAULT_SERVICE_NAMES) do
        
        if name ~= "CoreGui" then
            local cls = Instances.hasClass(name) and name or "Service"
            registerService(name, cls)
        end
    end

    local players = World.services.Players
    local workspaceSvc = World.services.Workspace
    local lighting = World.services.Lighting
    local runService = World.services.RunService
    local httpService = World.services.HttpService
    local tweenService = World.services.TweenService
    local userInput = World.services.UserInputService
    local guiService = World.services.GuiService
    local textService = World.services.TextService
    local contextAction = World.services.ContextActionService
    local replicatedStorage = World.services.ReplicatedStorage
    local serverScriptService = World.services.ServerScriptService
    local serverStorage = World.services.ServerStorage
    local starterGui = World.services.StarterGui
    local starterPack = World.services.StarterPack
    local starterPlayer = World.services.StarterPlayer
    local teams = World.services.Teams
    local teleportService = World.services.TeleportService
    local marketplace = World.services.MarketplaceService
    local insertService = World.services.InsertService
    local policyService = World.services.PolicyService
    local settingsService = World.services.SettingsService
    local localizationService = World.services.LocalizationService
    local socialService = World.services.SocialService
    local soundService = World.services.SoundService
    local pathfindingService = World.services.PathfindingService

    
    local function attachSignal(owner, name)
        local sig = Instances.newSignal(name, owner)
        owner.__signals[name] = sig
        return sig
    end

    attachSignal(runService, "Heartbeat")
    attachSignal(runService, "RenderStepped")
    attachSignal(runService, "Stepped")
    attachSignal(players, "PlayerAdded")
    attachSignal(players, "PlayerRemoving")
    attachSignal(textService, "TextMeasured")

    
    local TREE_EVENTS = {
        "ChildAdded", "ChildRemoved", "DescendantAdded", "DescendantRemoving",
        "AncestryChanged", "Changed", "Destroying",
    }
    for _, svc in pairs(World.services) do
        for _, name in ipairs(TREE_EVENTS) do
            if not svc.__signals[name] then attachSignal(svc, name) end
        end
    end

    local camera = new("Camera", { Name = "Camera", CFrame = Types.CFrame.new(0, 10, 20) })
    workspaceSvc.__props.CurrentCamera = camera
    runService.__props.CurrentCamera = camera
    Instances.addChild(workspaceSvc, camera)

    local baseplate = new("Part", { Name = "Baseplate", Position = Vector3.new(0, 0, 0) })
    Instances.addChild(workspaceSvc, baseplate)
    local terrain = new("Terrain", { Name = "Terrain" })
    Instances.addChild(workspaceSvc, terrain)
    workspaceSvc.__props.Terrain = terrain
    game.__props.Workspace = workspaceSvc

    local mouse = new("Mouse", { Name = "Mouse" })
    World.mouse = mouse

    local player = new("Player", playerProfile and {
        Name = playerProfile.userName, UserId = playerProfile.userId, DisplayName = playerProfile.displayName,
    } or { Name = "Player" })
    players.__props.LocalPlayer = player
    World.localPlayer = player
    if playerProfile then Instances.addChild(players, player) end

    local character = new("Model", { Name = "Character" })
    local humanoid = new("Humanoid", { Name = "Humanoid" })
    local head = new("Part", { Name = "Head" })
    local torso = new("Part", { Name = "Torso" })
    local rootPart = new("Part", { Name = "HumanoidRootPart" })
    local flightForce = new("BodyVelocity", { Name = "FlightVelocity" })
    Instances.addChild(character, humanoid)
    Instances.addChild(character, head)
    Instances.addChild(character, torso)
    Instances.addChild(character, rootPart)
    Instances.addChild(character, flightForce)
    humanoid.__props.RootPart = rootPart
    character.__props.PrimaryPart = rootPart
    player.__props.Character = character
    player.__props.CharacterAppearanceLoaded = true
    Instances.addChild(workspaceSvc, character)

    
    for _, name in ipairs({
        "CharacterAdded", "CharacterRemoving", "Changed", "ChildAdded",
        "ChildRemoved", "AncestryChanged", "Destroying", "DescendantAdded",
        "DescendantRemoving",
    }) do
        attachSignal(player, name)
    end
    for _, name in ipairs({
        "Died", "HealthChanged", "StateChanged", "Running", "Jumping",
        "Seated", "Touched", "MoveToFinished",
    }) do
        attachSignal(humanoid, name)
    end
    for _, part in ipairs({ character, head, torso, baseplate }) do
        attachSignal(part, "Touched")
        attachSignal(part, "TouchEnded")
    end

    local playerGui = new("PlayerGui", { Name = "PlayerGui" })
    Instances.addChild(player, playerGui)

    local backpack = new("Folder", { Name = "Backpack" })
    Instances.addChild(player, backpack)

    
    for name, svc in pairs(World.services) do
        if svc ~= game then Instances.addChild(game, svc) end
        rawset(svc, "__serviceParentLocked", true)
    end

    World.servicesList = {
        players, workspaceSvc, lighting, runService, httpService, tweenService,
        userInput, guiService, textService, contextAction, replicatedStorage,
        serverScriptService, serverStorage, starterGui, starterPack, starterPlayer,
        teams, teleportService, marketplace, insertService, policyService,
        settingsService, localizationService, socialService, soundService,
        pathfindingService,
    }

    World.camera = camera
    World.player = player
    World.character = character
    World.humanoid = humanoid
    World.workspace = workspaceSvc
    World.runService = runService
    World.httpService = httpService
    World.tweenService = tweenService
    World.userInputService = userInput
    World.guiService = guiService
    World.textService = textService
    World.replicatedStorage = replicatedStorage
    World.serverScriptService = serverScriptService
    World.starterGui = starterGui
    World.players = players
    World.lighting = lighting

    local function guiSize(inst, depth)
        if not inst or depth > 32 then return Types.Vector2.new(1920, 1080) end
        local props = rawget(inst, "__props")
        local size = props.Size
        if not size or not isType(size, "UDim2") then return guiSize(rawget(inst, "__parent"), depth + 1) end
        local parent = guiSize(rawget(inst, "__parent"), depth + 1)
        return Types.Vector2.new(math.max(0, parent.X * size.X.Scale + size.X.Offset),
            math.max(0, parent.Y * size.Y.Scale + size.Y.Offset))
    end
    Instances.computedProperty = function(inst, key)
        if key == "TextBounds" and (Instances.isA(inst, "TextLabel") or Instances.isA(inst, "TextButton")
            or Instances.isA(inst, "TextBox")) then
            local props = rawget(inst, "__props")
            local text = props.Text or ""
            if props.RichText then
                text = text:gsub("<br%s*/?>", "\n"):gsub("<[^>]*>", "")
                    :gsub("&lt;", "<"):gsub("&gt;", ">"):gsub("&quot;", '"'):gsub("&apos;", "'"):gsub("&amp;", "&")
            end
            local width = props.TextWrapped and guiSize(inst, 0).X or 0
            return true, measureText(text, props.TextSize or 14, props.Font or Enum.Font.SourceSans,
                Types.Vector2.new(width, 0))
        end
        return false
    end

    return World
end

return makeWorld
