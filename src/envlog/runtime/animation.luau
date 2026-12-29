return function(Types, Instances, World, Config, Trace)
    local E, active, all = Types.Enum, {}, setmetatable({}, { __mode = "k" })
    local clock, warned = 0, false
    local function p(inst) return rawget(inst, "__props") end
    local function signal(inst, name, ...) Instances.fireSignal(Instances.signalFor(inst, name), ...) end
    local function finite(value, default)
        if value == nil then return default end
        if type(value) ~= "number" or value ~= value or math.abs(value) == math.huge then error("finite number expected", 3) end
        return value
    end
    local function set(track, key, value)
        if p(track)[key] ~= value then p(track)[key] = value; Instances.propertyChanged(track, key, value) end
    end
    local function blend(track, goal, duration)
        local data = all[track]
        set(track, "WeightTarget", goal)
        data.fade = { from = p(track).WeightCurrent, target = goal, start = clock, duration = math.max(0, duration) }
        if duration <= 0 then set(track, "WeightCurrent", goal) end
    end
    local function endTrack(track)
        active[track] = nil
        set(track, "WeightCurrent", 0)
        signal(track, "Ended")
    end
    local function stop(track, fade)
        local data = all[track]
        if not data or not p(track).IsPlaying then return end
        set(track, "IsPlaying", false)
        data.stopping = true
        blend(track, 0, fade)
        signal(track, "Stopped")
        if fade <= 0 then endTrack(track) end
    end
    local function update(track, now)
        local data, props = all[track], p(track)
        if rawget(track, "__destroyed") or rawget(data.animator, "__destroyed") then active[track] = nil; return end
        local before, delta = props.TimePosition, math.max(0, now - data.last)
        data.last = now
        if props.IsPlaying then
            local position, length = before + delta * props.Speed, props.Length
            if length > 0 then
                if props.Looped then
                    local loops = math.abs(math.floor(position / length) - math.floor(before / length))
                    for _ = 1, math.min(loops, 16) do signal(track, "DidLoop") end
                    position %= length
                elseif position >= length and props.Speed >= 0 then position = length
                elseif position <= 0 and props.Speed < 0 then position = 0 end
            end
            set(track, "TimePosition", position)
            for _, frame in ipairs(data.frames) do
                local crossed = props.Speed >= 0 and before < frame.time and position >= frame.time
                    or props.Speed < 0 and before > frame.time and position <= frame.time
                if crossed then
                    if frame.name then signal(track, "KeyframeReached", frame.name) end
                    if frame.marker then signal(track, "Marker:" .. frame.marker, frame.value or "") end
                end
            end
            if length > 0 and not props.Looped and ((props.Speed >= 0 and position >= length) or (props.Speed < 0 and position <= 0)) then stop(track, 0) end
        end
        local fade = data.fade
        if fade then
            local alpha = fade.duration == 0 and 1 or math.clamp((now - fade.start) / fade.duration, 0, 1)
            set(track, "WeightCurrent", fade.from + (fade.target - fade.from) * alpha)
            if alpha == 1 then data.fade = nil; if data.stopping and active[track] then endTrack(track) end end
        end
    end
    local function load(animator, animation)
        if not Instances.isA(animation, "Animation") then error("Animation expected", 2) end
        local descriptor = (Config.animations or {})[p(animation).AnimationId]
        if not descriptor and not warned then
            warned = true
            Trace.note("Animation asset data is unavailable offline; unmapped tracks have unknown length and no synthesized keyframes")
        end
        descriptor = descriptor or {}
        local track = Instances.newInstance("AnimationTrack", { Animation = animation, Length = descriptor.length or 0,
            IsPlaying = false, Looped = descriptor.looped == true, Speed = 1, TimePosition = 0,
            WeightCurrent = 0, WeightTarget = 1, Priority = E.AnimationPriority.Core })
        all[track] = { animator = animator, frames = descriptor.keyframes or {}, last = clock }
        return track
    end
    Instances.defineClass("Animator", "Instance", nil, {
        LoadAnimation = load,
        GetPlayingAnimationTracks = function(self)
            local out = {}
            for track in pairs(active) do if all[track].animator == self and p(track).IsPlaying then out[#out + 1] = track end end
            table.sort(out, function(a, b) return all[a].order < all[b].order end)
            return out
        end,
    })
    local nextOrder = 0
    Instances.defineClass("AnimationTrack", "Instance", nil, {
        Play = function(self, fade, weight, speed)
            local data = all[self]
            if not data then error("AnimationTrack has no loaded animation", 2) end
            fade, weight, speed = finite(fade, 0.1), finite(weight, 1), finite(speed, 1)
            if fade < 0 then error("fadeTime must be nonnegative", 2) end
            if not p(self).IsPlaying then set(self, "TimePosition", speed < 0 and p(self).Length or 0) end
            nextOrder += 1
            data.order, data.last, data.stopping = nextOrder, clock, false
            active[self] = true
            set(self, "Speed", speed)
            set(self, "IsPlaying", true)
            blend(self, weight, fade)
            signal(data.animator, "AnimationPlayed", self)
        end,
        Stop = function(self, fade) stop(self, math.max(0, finite(fade, 0.1))) end,
        AdjustSpeed = function(self, speed)
            if active[self] then update(self, clock) end
            set(self, "Speed", finite(speed, 1))
        end,
        AdjustWeight = function(self, weight, fade)
            if not all[self] then error("AnimationTrack has no loaded animation", 2) end
            blend(self, finite(weight, 1), math.max(0, finite(fade, 0.1)))
        end,
        GetMarkerReachedSignal = function(self, name)
            if type(name) ~= "string" then error("string expected", 2) end
            return Instances.signalFor(self, "Marker:" .. name)
        end,
        GetTimeOfKeyframe = function(self, name)
            if type(name) ~= "string" then error("string expected", 2) end
            for _, frame in ipairs(all[self] and all[self].frames or {}) do if frame.name == name then return frame.time end end
            error("Keyframe not found: " .. name, 2)
        end,
    })
    local function animatorFor(self)
        for _, child in ipairs(rawget(self, "__children")) do if Instances.isA(child, "Animator") then return child end end
        local animator = Instances.newInstance("Animator")
        Instances.addChild(self, animator)
        return animator
    end
    for _, class in ipairs({ "Humanoid", "AnimationController" }) do
        Instances.defineClass(class, "Instance", nil, {
            LoadAnimation = function(self, animation) return load(animatorFor(self), animation) end,
            GetPlayingAnimationTracks = function(self) return Instances.plainDispatch(animatorFor(self), "GetPlayingAnimationTracks") end,
        })
    end
    local previousStep, previousWork = World.step, World.hasPendingWork
    World.step = function(now)
        clock = now
        if previousStep then previousStep(now) end
        for track in pairs(table.clone(active)) do update(track, now) end
    end
    World.hasPendingWork = function() return next(active) ~= nil or (previousWork and previousWork()) end
end
