

local function installReflection(Types, Instances, Api, Metadata, Reflection)
    local Capabilities, Enum = Types.SecurityCapabilities, Types.Enum
    local classes = Instances.CLASSES
    local metadata = Metadata.classes or {}
    local known = {}
    for name in pairs(Api) do known[name] = true end
    for name in pairs((Reflection or {}).classes or {}) do known[name] = true end
    local function options(filter)
        if filter ~= nil and type(filter) ~= "table" then error("reflection filter must be a table", 3) end
        filter = filter or {}
        if filter.Security ~= nil and not Types.isA(filter.Security, "SecurityCapabilities") then
            error("SecurityCapabilities expected", 3)
        end
        if filter.IsA ~= nil and type(filter.IsA) ~= "string" then error("IsA must be a string", 3) end
        for _, name in ipairs({ "ExcludeInherited", "ExcludeDisplay" }) do
            if filter[name] ~= nil and type(filter[name]) ~= "boolean" then error(name .. " must be a boolean", 3) end
        end
        return filter
    end
    local function derivedFrom(name, parent)
        for _, cls in ipairs(Instances.classChain(name)) do if cls.name == parent then return true end end
        return false
    end
    local legacySecurity = { PluginSecurity = "Plugin", LocalUserSecurity = "LocalUser",
        RobloxScriptSecurity = "RobloxScript", RobloxSecurity = "RobloxEngine" }
    local function permits(required, security, explicit)
        if explicit and required == nil then return nil end
        if not explicit then
            if security == "NotAccessibleSecurity" then return nil end
            local capability = legacySecurity[security]
            if capability then required = { capability } end
        end
        local items = {}
        for _, name in ipairs(required or {}) do
            local item = Enum.SecurityCapability[name]
            if not item then return nil end
            items[#items + 1] = item
        end
        return Capabilities.new(table.unpack(items))
    end
    local function allowed(required, security)
        return required ~= nil and security:Contains(required)
    end
    local function hasTag(tags, tag)
        return table.find(tags or {}, tag) ~= nil
    end
    local function copy(value)
        if type(value) ~= "table" then return value end
        local result = {}
        for key, item in pairs(value) do result[key] = copy(item) end
        return result
    end
    local children, childrenRevision = {}, -1
    local function subclasses(name)
        if childrenRevision ~= Instances.classRevision then
            children = {}
            for child in pairs(known) do
                local parent = Instances.classChain(child)[2]
                if parent then
                    children[parent.name] = children[parent.name] or {}
                    table.insert(children[parent.name], child)
                end
            end
            for _, list in pairs(children) do table.sort(list) end
            childrenRevision = Instances.classRevision
        end
        return table.clone(children[name] or {})
    end
    local function getClass(name, filter)
        if type(name) ~= "string" then error("class name must be a string", 3) end
        filter = options(filter)
        local cls = classes[name]
        if not cls or not known[name] or (filter.IsA and not derivedFrom(name, filter.IsA)) then return nil end
        local result = { Name = name, Superclass = Instances.classChain(name)[2] and Instances.classChain(name)[2].name,
            Subclasses = subclasses(name), Permits = {}, Serialized = not hasTag((metadata[name] or {}).tags, "NotReplicated") }
        if cls.creatable then result.Permits.New = Capabilities.new() end
        if cls.service then result.Permits.GetService = Capabilities.new() end
        if not filter.ExcludeDisplay then result.Display = { Category = "General" } end
        return result
    end
    local kindMap = { Property = "props", Function = "methods", Event = "events" }
    local typeAliases = { Bool = "bool", String = "string", Float32 = "float", Float64 = "double",
        Int32 = "int", Int64 = "int64", Ref = "Instance" }
    local function reflectedType(name)
        if name:sub(1, 5) == "Enum." then return { Category = "Enum", Name = name:sub(6) } end
        return { Name = typeAliases[name] or name }
    end
    local function defaultValue(parameter)
        local value = parameter.Default
        local valueType = parameter.Type or {}
        if value == "nil" or value == nil then return nil end
        if valueType.Name == "string" then return value end
        if valueType.Category == "Enum" then
            local enumName, itemName = value:match("^Enum%.([^%.]+)%.(.+)$")
            if enumName and enumName ~= valueType.Name then return nil end
            local enum = Enum[valueType.Name]
            return enum and enum[itemName or value]
        end
        if value == "{}" and (valueType.Name == "Array" or valueType.Name == "Dictionary"
            or valueType.Name == "Instances") then return {} end
        if value == "true" then return true end
        if value == "false" then return false end
        if tonumber(value) then return tonumber(value) end
        return nil 
    end
    local function listMembers(name, kind, filter)
        if type(name) ~= "string" then error("class name must be a string", 3) end
        filter = options(filter)
        if not classes[name] or not known[name] then return nil end
        local security = filter.Security or Capabilities.fromCurrent()
        local result, seen = {}, {}
        for _, cls in ipairs(Instances.classChain(name)) do
            local records = {}
            for _, member in ipairs((metadata[cls.name] or {}).members or {}) do
                if member.MemberType == kind then records[member.Name] = member end
            end
            local catalogue = Api[cls.name] or {}
            local reflected = ((Reflection or {}).classes or {})[cls.name] or {}
            local names = {}
            for member in pairs(catalogue[kindMap[kind]] or {}) do names[member] = true end
            for member in pairs(records) do names[member] = true end
            if kind == "Property" then
                for member in pairs(reflected.properties or {}) do names[member] = true end
            end
            for member in pairs(names) do
                if not seen[member] then
                    seen[member] = true
                    local data = records[member]
                    local entry = { Name = member, Owner = cls.name, Permits = {} }
                    local caps = data and data.Capabilities
                    local securityInfo = data and data.Security
                    if kind == "Property" then
                        local property = (reflected.properties or {})[member]
                        entry.Type = data and copy(data.ValueType)
                            or reflectedType(property and property.type or (catalogue.props or {})[member] or "Variant")
                        entry.Serialized = data and data.Serialization and data.Serialization.CanSave == true or false
                        entry.Permits.Read = permits(caps and caps.Read, securityInfo and securityInfo.Read, caps ~= nil)
                        if not (data and hasTag(data.Tags, "ReadOnly")) then
                            entry.Permits.Write = permits(caps and caps.Write, securityInfo and securityInfo.Write, caps ~= nil)
                        end
                        if not data and property then
                            if property.scriptability ~= "Read" and property.scriptability ~= "ReadWrite" then entry.Permits.Read = nil end
                            if property.scriptability ~= "Write" and property.scriptability ~= "ReadWrite" then entry.Permits.Write = nil end
                        end
                        if data and (data.ThreadSafety == "ReadSafe" or data.ThreadSafety == "Safe") then
                            entry.Permits.ReadParallel = entry.Permits.Read
                        end
                        if data and data.ThreadSafety == "Safe" then entry.Permits.WriteParallel = entry.Permits.Write end
                        if not allowed(entry.Permits.Read, security) and not allowed(entry.Permits.Write, security) then entry = nil end
                    else
                        if data then
                            entry.Parameters = {}
                            for _, parameter in ipairs(data.Parameters or {}) do
                                entry.Parameters[#entry.Parameters + 1] = { Name = parameter.Name, Type = copy(parameter.Type),
                                    DefaultValue = defaultValue(parameter) }
                            end
                        end
                        if kind == "Function" then
                            entry.ReturnType = data and copy(data.ReturnType)
                            entry.CanYield = data and hasTag(data.Tags, "Yields") or false
                            entry.Permits.Call = permits(caps, securityInfo, caps ~= nil)
                            if data and data.ThreadSafety == "Safe" then entry.Permits.CallParallel = entry.Permits.Call end
                            if not allowed(entry.Permits.Call, security) then entry = nil end
                        else
                            entry.Permits.Listen = permits(caps, securityInfo, caps ~= nil)
                            if not allowed(entry.Permits.Listen, security) then entry = nil end
                        end
                    end
                    if entry then
                        if not filter.ExcludeDisplay then
                            entry.Display = kind == "Property" and { Category = data and data.Category or "General" } or {}
                        end
                        result[#result + 1] = entry
                    end
                end
            end
            if filter.ExcludeInherited then break end
        end
        table.sort(result, function(a, b) return a.Name < b.Name end)
        return result
    end
    Instances.defineClass("ReflectionService", "Instance", {}, {
        GetClass = function(_, name, filter) return getClass(name, filter) end,
        GetClasses = function(_, filter)
            local result = {}
            filter = options(filter)
            for name in pairs(known) do
                local entry = getClass(name, filter)
                if entry then result[#result + 1] = entry end
            end
            table.sort(result, function(a, b) return a.Name < b.Name end)
            return result
        end,
        GetPropertiesOfClass = function(_, name, filter) return listMembers(name, "Property", filter) end,
        GetMethodsOfClass = function(_, name, filter) return listMembers(name, "Function", filter) end,
        GetEventsOfClass = function(_, name, filter) return listMembers(name, "Event", filter) end,
    })
end
return installReflection
