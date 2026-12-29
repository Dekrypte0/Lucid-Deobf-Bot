-- Adapted from the preserved donor's metadata/override model. Overrides are
-- per Instance; privileged access never changes the ordinary access policy.
local function installExecutorProperties(Types, Instances, Metadata)
    local overrides = setmetatable({}, { __mode = "k" })
    local members = {}
    for class, data in pairs(Metadata.classes or {}) do
        local indexed = {}
        for _, member in ipairs(data.members or {}) do indexed[member.Name] = member end
        members[class] = indexed
    end
    local function memberInfo(inst, key)
        for _, cls in ipairs(Instances.classChain(rawget(inst, "__class"))) do
            local info = (members[cls.name] or {})[key]
            if info then return info end
        end
    end
    local function target(value)
        return assert(Instances.resolve(value), "Instance expected")
    end
    local function property(inst, key)
        if type(key) ~= "string" then error("string expected", 3) end
        local info = Instances.getPropertyInfo(rawget(inst, "__class"), key)
        local member = memberInfo(inst, key)
        if (member and member.MemberType ~= "Property")
            or (not info and not member and rawget(inst, "__props")[key] == nil and key ~= "Parent") then
            error(key .. " is not a valid property of " .. rawget(inst, "__class"), 3)
        end
        return info, member
    end
    local function baseScriptable(info, member)
        local tags = info and info.tags or member and member.Tags or {}
        return not (info and (info.hidden or info.scriptability == "None"))
            and not table.find(tags, "NotScriptable") and not table.find(tags, "Hidden")
    end
    function Instances.propertyScriptable(inst, key)
        inst = target(inst)
        local info, member = property(inst, key)
        local override = overrides[inst]
        if override and override[key] ~= nil then return override[key] end
        return baseScriptable(info, member)
    end
    function Instances.setPropertyScriptable(inst, key, state)
        inst = target(inst)
        if type(state) ~= "boolean" then error("boolean expected", 2) end
        local previous = Instances.propertyScriptable(inst, key)
        overrides[inst] = overrides[inst] or {}
        overrides[inst][key] = state
        return previous
    end
    function Instances.propertyAccessBlocked(inst, key)
        local override = overrides[inst]
        if override and override[key] ~= nil then return not override[key] end
        local info = Instances.getPropertyInfo(rawget(inst, "__class"), key)
        -- Custom security checks stay with the existing capability guards.
        return info ~= nil and info.scriptability == "None"
    end
    function Instances.hiddenProperty(inst, key)
        inst = target(inst)
        property(inst, key)
        return Instances.readPrivilegedProperty(inst, key), not Instances.propertyScriptable(inst, key)
    end
    function Instances.setHiddenProperty(inst, key, value)
        inst = target(inst)
        property(inst, key)
        local hidden = not Instances.propertyScriptable(inst, key)
        Instances.writePrivilegedProperty(inst, key, value)
        return hidden
    end
    function Instances.callbackValue(inst, key)
        inst = target(inst)
        if type(key) ~= "string" then error("string expected", 2) end
        local member = memberInfo(inst, key)
        if not member or member.MemberType ~= "Callback" then error(key .. " is not a callback member", 2) end
        return rawget(inst, "__props")[key]
    end
    function Instances.isCallbackMember(inst, key)
        local member = memberInfo(inst, key)
        return member ~= nil and member.MemberType == "Callback"
    end
    function Instances.propertySnapshot(inst, hiddenOnly)
        inst = target(inst)
        local result, seen = {}, {}
        for _, cls in ipairs(Instances.classChain(rawget(inst, "__class"))) do
            local names = {}
            for name in pairs(cls.props or {}) do names[name] = true end
            for name in pairs(cls.reflectedProps or {}) do names[name] = true end
            for name, member in pairs(members[cls.name] or {}) do
                if member.MemberType == "Property" then names[name] = true end
            end
            for name in pairs(names) do
                if not seen[name] then
                    seen[name] = true
                    local hidden = not Instances.propertyScriptable(inst, name)
                    if not hiddenOnly or hidden then result[name] = Instances.readPrivilegedProperty(inst, name) end
                end
            end
        end
        return result
    end
    -- Fire's serialized alias stores the same value as the public Size member.
    Instances.propertyAlias = function(inst, key)
        if rawget(inst, "__class") == "Fire" and key == "size_xml" then return "Size" end
        return key
    end
end
return installExecutorProperties
