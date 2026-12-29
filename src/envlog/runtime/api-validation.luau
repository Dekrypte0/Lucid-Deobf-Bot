return function(Types, Instances, Metadata)
    local methods = {}
    for class, data in pairs(Metadata.classes or {}) do
        local indexed = {}
        for _, member in ipairs(data.members or {}) do
            if member.MemberType == "Function" then indexed[member.Name] = member.Parameters or {} end
        end
        methods[class] = indexed
    end
    local groups = { Array = true, Dictionary = true, Map = true, Tuple = true, Objects = true, Instances = true }
    local numbers = { int = true, int64 = true, float = true, double = true, number = true }
    local function convert(value, descriptor)
        local kind, name = descriptor.Category, descriptor.Name
        if name == "Variant" or name == "Tuple" or name == "null" then return true, value end
        if numbers[name] then
            if type(value) ~= "number" or value ~= value or value == math.huge or value == -math.huge then
                return false, value
            end
            if (name == "int" or name == "int64") and value % 1 ~= 0 then return false, value end
            return true, value
        end
        if name == "string" or name == "ContentId" then
            return type(value) == "string", value
        end
        if name == "bool" then return type(value) == "boolean", value end
        if name == "Function" or name == "function" then return type(value) == "function", value end
        if groups[name] then return type(value) == "table" and not Instances.resolve(value) and not Types.valueType(value), value end
        if kind == "Class" then
            local target = Instances.resolve(value)
            return target ~= nil and Instances.isA(target, name), target
        end
        if kind == "Enum" then
            local enum = Types.Enum[name]
            return Types.valueType(value) == "EnumItem" and value.EnumType == enum, value
        end
        if Types[name] then return Types.isA(value, name), value end
        return true, value
    end
    Instances.validateMethod = function(self, method, args)
        local parameters
        for _, cls in ipairs(Instances.classChain(rawget(self, "__class"))) do
            parameters = (methods[cls.name] or {})[method]
            if parameters then break end
        end
        if not parameters then return args end
        for index, parameter in ipairs(parameters) do
            local value = args[index]
            local descriptor = parameter.Type or {}
            local optional = parameter.Default ~= nil or descriptor.Name == "Variant"
                or (descriptor.Category == "Group" and descriptor.Name == "Tuple")
                or (method == "WaitForChild" and index == 2)
            if method == "GetDebugId" and index == 1 and type(value) == "number" then
                optional = true
                descriptor = { Category = "Primitive", Name = "debug-scope" }
            end
            if value == nil and not optional then
                error("Argument " .. index .. " missing or nil", 3)
            end
            if value ~= nil then
                local accepted, converted = convert(value, descriptor)
                if not accepted then
                    error("invalid argument #" .. index .. " to '" .. method .. "' ("
                        .. tostring(descriptor.Name) .. " expected)", 3)
                end
                args[index] = converted
            end
        end
        return args
    end
end
