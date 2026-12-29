



local function makeSpatial(Types, Instances, Trace)
    local V, CF, Enum = Types.Vector3, Types.CFrame, Types.Enum
    local axes = { V.xAxis, V.yAxis, V.zAxis }
    local warned = {}
    local function partial(resource, message)
        if warned[resource] then return end
        warned[resource] = true
        Trace.limit(resource, 0, 0, message)
    end
    local function finite(n) return type(n) == "number" and n == n and math.abs(n) < math.huge end
    local function vector(v)
        if (type(v) ~= "vector" and getmetatable(v) ~= V) or not finite(v.X) or not finite(v.Y) or not finite(v.Z) then
            error("finite Vector3 expected", 3)
        end
    end
    local function size(v)
        vector(v)
        if v.X < 0 or v.Y < 0 or v.Z < 0 then error("nonnegative size expected", 3) end
    end
    local function cframe(cf)
        if getmetatable(cf) ~= CF then error("CFrame expected", 3) end
        for _, n in ipairs({cf:GetComponents()}) do if not finite(n) then error("finite CFrame expected", 3) end end
    end
    local function params(p, name)
        if p == nil then p = Types[name].new() end
        local data = Types.queryParamsData(p, name)
        if not data then error(name .. " expected", 3) end
        if data.CollisionGroup ~= "Default" and not data.BruteForceAllSlow then
            partial("spatial-collision-groups", "Custom collision group masks are unavailable; spatial query uses the default collision mask")
        end
        return data
    end
    local function matches(part, list)
        local node = part
        while node do
            for _, entry in ipairs(list) do if node == entry then return true end end
            node = rawget(node, "__parent")
        end
        return false
    end
    local function eligible(part, p)
        local props = rawget(part, "__props")
        if not p.BruteForceAllSlow then
            if p.RespectCanCollide then
                if props.CanCollide == false then return false end
            elseif props.CanQuery == false and props.CanCollide == false then return false end
            if (props.CollisionGroup or "Default") ~= "Default" then
                partial("spatial-collision-groups", "Custom collision group masks are unavailable; spatial query uses the default collision mask")
            end
        end
        local legacy = matches(part, p.FilterDescendantsInstances)
        if p.FilterType == Enum.RaycastFilterType.Include then
            if not legacy then return false end
        elseif legacy then return false end
        if p.IncludeInstances ~= nil and not matches(part, p.IncludeInstances) then return false end
        return not (p.ExcludeInstances and matches(part, p.ExcludeInstances))
    end
    local function parts(root, p, visit)
        local pending = {root}
        while #pending > 0 do
            local node = table.remove(pending)
            for _, child in ipairs(rawget(node, "__children") or {}) do
                if not rawget(child, "__destroyed") and not Instances.isA(child, "WorldRoot") then
                    if Instances.isA(child, "BasePart") and not Instances.isA(child, "Terrain") and eligible(child, p) then
                        if visit(child) then return end
                    end
                    pending[#pending + 1] = child
                end
            end
        end
    end
    local function box(cf, dimensions)
        return { cf = cf, center = cf.Position, half = dimensions * 0.5,
            axes = { cf.RightVector, cf.UpVector, cf.ZVector } }
    end
    local function partBox(part)
        local props = rawget(part, "__props")
        return box(props.CFrame or CF.new(props.Position or V.zero), props.Size or V.new(4, 1, 2))
    end
    local function components(v) return {v.X, v.Y, v.Z} end
    local function extent(b, axis)
        return math.abs(b.axes[1]:Dot(axis)) * b.half.X
            + math.abs(b.axes[2]:Dot(axis)) * b.half.Y
            + math.abs(b.axes[3]:Dot(axis)) * b.half.Z
    end
    local function boxes(a, b, tolerance)
        local delta = b.center - a.center
        local function separate(axis)
            local magnitude = axis.Magnitude
            if magnitude < 1e-9 then return false end
            return math.abs(delta:Dot(axis)) > extent(a, axis) + extent(b, axis) + (tolerance + 1e-8) * magnitude
        end
        for i = 1, 3 do
            if separate(a.axes[i]) or separate(b.axes[i]) then return false end
            for j = 1, 3 do if separate(a.axes[i]:Cross(b.axes[j])) then return false end end
        end
        return true
    end
    local function sphereBox(center, radius, b)
        local localPoint = b.cf:PointToObjectSpace(center)
        local nearest = V.new(math.clamp(localPoint.X, -b.half.X, b.half.X),
            math.clamp(localPoint.Y, -b.half.Y, b.half.Y), math.clamp(localPoint.Z, -b.half.Z, b.half.Z))
        return (localPoint - nearest).Magnitude <= radius + 1e-8
    end
    local function primitive(part, b)
        local props = rawget(part, "__props")
        if rawget(part, "__class") == "Part" then
            if props.Shape == Enum.PartType.Block then return "box" end
            if props.Shape == Enum.PartType.Ball and math.abs(b.half.X - b.half.Y) < 1e-7
                and math.abs(b.half.X - b.half.Z) < 1e-7 then return "sphere" end
        end
        partial("spatial-geometry", "Exact collision geometry for this part is unavailable; spatial query uses its oriented bounding box")
        return "box"
    end
    local function rayBox(origin, direction, length, b)
        local o, d, h = components(b.cf:PointToObjectSpace(origin)), components(b.cf:VectorToObjectSpace(direction)), components(b.half)
        local enter, leave, normal, exitNormal = -math.huge, math.huge, nil, nil
        for i = 1, 3 do
            if math.abs(d[i]) < 1e-12 then
                if o[i] < -h[i] or o[i] > h[i] then return nil end
            else
                local near, far = (-h[i] - o[i]) / d[i], (h[i] - o[i]) / d[i]
                local sign = -1
                if near > far then near, far = far, near; sign = 1 end
                if near > enter then enter = near; normal = axes[i] * sign end
                if far < leave then leave = far; exitNormal = axes[i] * -sign end
                if enter > leave then return nil end
            end
        end
        if enter < 0 then enter, normal = leave, exitNormal end
        if enter < 0 or enter > length or not normal then return nil end
        return enter, b.cf:VectorToWorldSpace(normal).Unit
    end
    local function raySphere(origin, direction, length, b)
        local offset = origin - b.center
        local projection = offset:Dot(direction)
        local discriminant = projection * projection - offset:Dot(offset) + b.half.X * b.half.X
        if discriminant < 0 then return nil end
        local distance = -projection - math.sqrt(discriminant)
        if distance < 0 then distance = -projection + math.sqrt(discriminant) end
        if distance < 0 or distance > length then return nil end
        return distance, (origin + direction * distance - b.center).Unit
    end
    local Result = { __type = "RaycastResult" }
    Result.__index = Result
    
    Types.RaycastResult = Result
    local methods = {}
    function methods.Raycast(self, origin, direction, p)
        vector(origin); vector(direction)
        p = params(p, "RaycastParams")
        if p.Margin ~= 0 then
            partial("spatial-margin", "Raycast margin sweeps are unavailable; the result covers only the center ray")
        end
        local length = direction.Magnitude
        if length == 0 then return nil end
        if not finite(length) then error("finite direction magnitude expected", 2) end
        local unit = direction / length
        local closest, result = length, nil
        parts(self, p, function(part)
            local b = partBox(part)
            local kind = primitive(part, b)
            local distance, normal
            if kind == "sphere" then distance, normal = raySphere(origin, unit, closest, b)
            else distance, normal = rayBox(origin, unit, closest, b) end
            if distance and (not result or distance < closest) then
                closest = distance
                result = Types.registerValue(table.freeze(setmetatable({ Instance = part, Position = origin + unit * distance,
                    Normal = normal, Distance = distance, Material = rawget(part, "__props").Material or Enum.Material.Plastic }, Result)), "RaycastResult")
            end
        end)
        return result
    end
    local function overlap(self, p, intersects)
        local out = {}
        parts(self, p, function(part)
            if intersects(part, partBox(part)) then
                out[#out + 1] = part
                return p.MaxParts > 0 and #out >= p.MaxParts
            end
        end)
        return out
    end
    function methods.GetPartBoundsInBox(self, cf, dimensions, p)
        cframe(cf); size(dimensions); p = params(p, "OverlapParams")
        local query = box(cf, dimensions)
        return overlap(self, p, function(_, b) return boxes(query, b, p.Tolerance) end)
    end
    function methods.GetPartBoundsInRadius(self, center, radius, p)
        vector(center)
        if not finite(radius) or radius < 0 then error("finite nonnegative radius expected", 2) end
        p = params(p, "OverlapParams")
        return overlap(self, p, function(_, b) return sphereBox(center, radius + p.Tolerance, b) end)
    end
    function methods.GetPartsInPart(self, part, p)
        if type(part) ~= "table" or not rawget(part, "__class") or not Instances.isA(part, "BasePart") then error("BasePart expected", 2) end
        p = params(p, "OverlapParams")
        local root = rawget(part, "__parent")
        while root and not Instances.isA(root, "WorldRoot") do root = rawget(root, "__parent") end
        if root ~= self then error("query part must be in the same WorldRoot", 2) end
        local query = partBox(part)
        local kind = primitive(part, query)
        return overlap(self, p, function(other, b)
            if other == part then return false end
            local otherKind = primitive(other, b)
            if kind == "sphere" and otherKind == "sphere" then
                return (query.center - b.center).Magnitude <= query.half.X + b.half.X + p.Tolerance
            elseif kind == "sphere" then return sphereBox(query.center, query.half.X + p.Tolerance, b)
            elseif otherKind == "sphere" then return sphereBox(b.center, b.half.X + p.Tolerance, query)
            else return boxes(query, b, p.Tolerance) end
        end)
    end
    return methods
end
return makeSpatial
