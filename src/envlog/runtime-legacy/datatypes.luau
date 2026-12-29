




local makeDateTime, makeRandom = ...
local Types = {}
local VALUE_TYPES = setmetatable({}, { __mode = "k" })
local METATABLE_TYPES = setmetatable({}, { __mode = "k" })
local nativeSetmetatable = setmetatable
local function setmetatable(value, mt)
    local result = nativeSetmetatable(value, mt)
    VALUE_TYPES[result] = mt and METATABLE_TYPES[mt] or nil
    return result
end
Types.registerValue = function(value, name)
    VALUE_TYPES[value] = name
    return value
end

local function tag(mt, name)
    mt.__type = name
    METATABLE_TYPES[mt] = name
    return mt
end

local function numberArg(value, default)
    if value == nil and default ~= nil then return default end
    if type(value) == "number" then return value end
    if type(value) == "string" and tonumber(value) then return tonumber(value) end
    error("number expected", 3)
end

local function isA(v, name)
    if type(v) == "vector" then return name == "Vector3" end
    return VALUE_TYPES[v] == name
end

local function vectorArg(value, name)
    if not isA(value, name) then error(name .. " expected", 3) end
    return value
end


local Vector2 = {}
Vector2.__index = Vector2
tag(Vector2, "Vector2")

function Vector2.new(x, y)
    return table.freeze(setmetatable({ X = numberArg(x, 0), Y = numberArg(y, 0) }, Vector2))
end
Vector2.__add = function(a, b) vectorArg(a, "Vector2"); vectorArg(b, "Vector2"); return Vector2.new(a.X + b.X, a.Y + b.Y) end
Vector2.__sub = function(a, b) vectorArg(a, "Vector2"); vectorArg(b, "Vector2"); return Vector2.new(a.X - b.X, a.Y - b.Y) end
Vector2.__mul = function(a, b)
    if type(a) == "number" then return Vector2.new(a * b.X, a * b.Y) end
    if isA(b, "Vector2") then return Vector2.new(a.X * b.X, a.Y * b.Y) end
    return Vector2.new(a.X * b, a.Y * b)
end
Vector2.__div = function(a, b)
    if type(a) == "number" then return Vector2.new(a / b.X, a / b.Y) end
    if isA(b, "Vector2") then return Vector2.new(a.X / b.X, a.Y / b.Y) end
    return Vector2.new(a.X / b, a.Y / b)
end
Vector2.__unm = function(a) return Vector2.new(-a.X, -a.Y) end
Vector2.__eq = function(a, b) return a.X == b.X and a.Y == b.Y end
Vector2.__tostring = function(a) return ("%g, %g"):format(a.X, a.Y) end

function Vector2:Dot(v) vectorArg(self, "Vector2"); vectorArg(v, "Vector2"); return self.X * v.X + self.Y * v.Y end
function Vector2:Cross(v) vectorArg(self, "Vector2"); vectorArg(v, "Vector2"); return self.X * v.Y - self.Y * v.X end
function Vector2:Distance(v) return (self - v).Magnitude end
function Vector2:Lerp(v, a) return Vector2.new(self.X + (v.X - self.X) * a, self.Y + (v.Y - self.Y) * a) end


Vector2.__index = function(self, key)
    local v = Vector2[key]
    if v ~= nil then return v end
    if key == "Magnitude" then return math.sqrt(self.X * self.X + self.Y * self.Y) end
    if key == "Unit" then
        local m = math.sqrt(self.X * self.X + self.Y * self.Y)
        return Vector2.new(self.X / m, self.Y / m)
    end
    if key == "x" then return self.X elseif key == "y" then return self.Y end
    if key == "magnitude" then return self.Magnitude elseif key == "unit" then return self.Unit end
    error(tostring(key) .. " is not a valid member of Vector2", 2)
end

Types.Vector2 = Vector2
Vector2.zero = Vector2.new(0, 0)
Vector2.one = Vector2.new(1, 1)
Vector2.xAxis = Vector2.new(1, 0)
Vector2.yAxis = Vector2.new(0, 1)


local Vector3 = {}
Vector3.__index = Vector3
tag(Vector3, "Vector3")

function Vector3.new(x, y, z)
    return table.freeze(setmetatable({ X = numberArg(x, 0), Y = numberArg(y, 0), Z = numberArg(z, 0) }, Vector3))
end
Vector3.__add = function(a, b) vectorArg(a, "Vector3"); vectorArg(b, "Vector3"); return Vector3.new(a.X + b.X, a.Y + b.Y, a.Z + b.Z) end
Vector3.__sub = function(a, b) vectorArg(a, "Vector3"); vectorArg(b, "Vector3"); return Vector3.new(a.X - b.X, a.Y - b.Y, a.Z - b.Z) end
Vector3.__mul = function(a, b)
    if type(a) == "number" and isA(b, "Vector3") then return Vector3.new(a * b.X, a * b.Y, a * b.Z) end
    if isA(b, "Vector3") then return Vector3.new(a.X * b.X, a.Y * b.Y, a.Z * b.Z) end
    return Vector3.new(a.X * b, a.Y * b, a.Z * b)
end
Vector3.__unm = function(a) return Vector3.new(-a.X, -a.Y, -a.Z) end
Vector3.__div = function(a, b)
    if type(a) == "number" then return Vector3.new(a / b.X, a / b.Y, a / b.Z) end
    if isA(b, "Vector3") then return Vector3.new(a.X / b.X, a.Y / b.Y, a.Z / b.Z) end
    return Vector3.new(a.X / b, a.Y / b, a.Z / b)
end
Vector3.__eq = function(a, b) return a.X == b.X and a.Y == b.Y and a.Z == b.Z end
Vector3.__tostring = function(a) return ("%g, %g, %g"):format(a.X, a.Y, a.Z) end

function Vector3:Dot(v) vectorArg(self, "Vector3"); vectorArg(v, "Vector3"); return self.X * v.X + self.Y * v.Y + self.Z * v.Z end
function Vector3:Cross(v)
    vectorArg(self, "Vector3"); vectorArg(v, "Vector3")
    return Vector3.new(self.Y * v.Z - self.Z * v.Y, self.Z * v.X - self.X * v.Z, self.X * v.Y - self.Y * v.X)
end
function Vector3:Distance(v) return (self - v).Magnitude end
function Vector3:Lerp(v, a) return Vector3.new(self.X + (v.X - self.X) * a, self.Y + (v.Y - self.Y) * a, self.Z + (v.Z - self.Z) * a) end
function Vector3:ToVector2() return Types.Vector2.new(self.X, self.Y) end


Vector3.__index = function(self, key)
    local v = Vector3[key]
    if v ~= nil then return v end
    if key == "Magnitude" then return math.sqrt(self.X * self.X + self.Y * self.Y + self.Z * self.Z) end
    if key == "Unit" then
        local m = math.sqrt(self.X * self.X + self.Y * self.Y + self.Z * self.Z)
        return Vector3.new(self.X / m, self.Y / m, self.Z / m)
    end
    if key == "x" then return self.X elseif key == "y" then return self.Y elseif key == "z" then return self.Z end
    if key == "magnitude" then return self.Magnitude elseif key == "unit" then return self.Unit end
    error(tostring(key) .. " is not a valid member of Vector3", 2)
end

Types.Vector3 = Vector3
Vector3.zero = Vector3.new(0, 0, 0)
Vector3.one = Vector3.new(1, 1, 1)
Vector3.xAxis = Vector3.new(1, 0, 0)
Vector3.yAxis = Vector3.new(0, 1, 0)
Vector3.zAxis = Vector3.new(0, 0, 1)

for _, entry in ipairs({ { Vector2, "Vector2", { "X", "Y" } }, { Vector3, "Vector3", { "X", "Y", "Z" } } }) do
    local lib, name, axes = entry[1], entry[2], entry[3]
    local function map(self, fn)
        vectorArg(self, name)
        local out = {}
        for i, key in ipairs(axes) do out[i] = fn(self[key]) end
        return lib.new(unpack(out))
    end
    lib.Abs = function(self) return map(self, math.abs) end
    lib.Floor = function(self) return map(self, math.floor) end
    lib.Ceil = function(self) return map(self, math.ceil) end
    lib.Sign = function(self) return map(self, math.sign) end
    for key, op in pairs({ Min = math.min, Max = math.max }) do
        lib[key] = function(self, ...)
            vectorArg(self, name)
            local out = {}
            for i, axis in ipairs(axes) do out[i] = self[axis] end
            for _, other in ipairs({ ... }) do
                vectorArg(other, name)
                for i, axis in ipairs(axes) do out[i] = op(out[i], other[axis]) end
            end
            return lib.new(unpack(out))
        end
    end
    lib.FuzzyEq = function(self, other, epsilon)
        vectorArg(self, name); vectorArg(other, name)
        epsilon = numberArg(epsilon, 1e-5)
        for _, axis in ipairs(axes) do
            local a, b = self[axis], other[axis]
            local scale = name == "Vector3" and math.max(1, math.abs(a), math.abs(b)) or 1
            if not (math.abs(a - b) <= epsilon * scale) then return false end
        end
        return true
    end
    lib.lerp = lib.Lerp
end
function Vector2:Angle(other, signed)
    vectorArg(other, "Vector2")
    local cross = self:Cross(other)
    local angle = math.atan2(math.abs(cross), self:Dot(other))
    return signed and cross < 0 and -angle or angle
end
function Vector3:Angle(other, axis)
    vectorArg(other, "Vector3")
    local cross = self:Cross(other)
    local angle = math.atan2(cross.Magnitude, self:Dot(other))
    if axis ~= nil and cross:Dot(vectorArg(axis, "Vector3")) < 0 then return -angle end
    return angle
end


local CFrame = {}
tag(CFrame, "CFrame")

local function rotXY(rx, ry, rz)
    local cx, sx = math.cos(rx), math.sin(rx)
    local cy, sy = math.cos(ry), math.sin(ry)
    local cz, sz = math.cos(rz), math.sin(rz)
    
    return {
        cy * cz, -cy * sz, sy,
        cx * sz + sx * sy * cz, cx * cz - sx * sy * sz, -sx * cy,
        sx * sz - cx * sy * cz, sx * cz + cx * sy * sz, cx * cy,
    }
end

local function cframe(pos, rot)
    local c = { Position = pos or Vector3.new(0, 0, 0) }
    for i = 1, 9 do c[i] = rot[i] end
    return table.freeze(setmetatable(c, CFrame))
end

local function quaternionRotation(x, y, z, w)
    local scale = math.max(math.abs(x), math.abs(y), math.abs(z), math.abs(w))
    if scale == 0 then return rotXY(0, 0, 0) end
    x, y, z, w = x / scale, y / scale, z / scale, w / scale
    local s = 2 / (x * x + y * y + z * z + w * w)
    return {
        1 - s * (y * y + z * z), s * (x * y - z * w), s * (x * z + y * w),
        s * (x * y + z * w), 1 - s * (x * x + z * z), s * (y * z - x * w),
        s * (x * z - y * w), s * (y * z + x * w), 1 - s * (x * x + y * y),
    }
end

function CFrame.new(...)
    local n, a = select("#", ...), { ... }
    if n == 0 then return cframe(Vector3.zero, rotXY(0, 0, 0)) end
    if n == 1 and isA(a[1], "Vector3") then return cframe(a[1], rotXY(0, 0, 0)) end
    if n == 2 and isA(a[1], "Vector3") and isA(a[2], "Vector3") then return CFrame.lookAt(a[1], a[2]) end
    if n ~= 3 and n ~= 7 and n ~= 12 then error("invalid arguments to CFrame.new", 2) end
    for i = 1, n do a[i] = numberArg(a[i]) end
    local pos = Vector3.new(a[1], a[2], a[3])
    if n == 3 then return cframe(pos, rotXY(0, 0, 0)) end
    if n == 7 then return cframe(pos, quaternionRotation(a[4], a[5], a[6], a[7])) end
    return cframe(pos, { unpack(a, 4, 12) })
end

function CFrame.fromEulerAnglesXYZ(rx, ry, rz)
    return cframe(Vector3.new(0, 0, 0), rotXY(rx, ry, rz))
end
CFrame.Angles = CFrame.fromEulerAnglesXYZ

function CFrame.fromEulerAnglesYXZ(rx, ry, rz)
    local cx, sx = math.cos(rx), math.sin(rx)
    local cy, sy = math.cos(ry), math.sin(ry)
    local cz, sz = math.cos(rz), math.sin(rz)
    return cframe(Vector3.zero, {
        cy * cz + sy * sx * sz, -cy * sz + sy * sx * cz, sy * cx,
        cx * sz, cx * cz, -sx,
        -sy * cz + cy * sx * sz, sy * sz + cy * sx * cz, cy * cx,
    })
end
CFrame.fromOrientation = CFrame.fromEulerAnglesYXZ

function CFrame.fromAxisAngle(axis, angle)
    vectorArg(axis, "Vector3")
    angle = numberArg(angle)
    local scale = math.max(math.abs(axis.X), math.abs(axis.Y), math.abs(axis.Z))
    if scale == 0 then return cframe(Vector3.zero, rotXY(0, 0, 0)) end
    local unit = (axis / scale).Unit
    local s = math.sin(angle / 2)
    return cframe(Vector3.zero, quaternionRotation(unit.X * s, unit.Y * s, unit.Z * s, math.cos(angle / 2)))
end

local function safeUnit(v, fallback)
    return v.Magnitude > 1e-12 and v.Unit or fallback
end

local function orthonormalAxes(right, up)
    right = safeUnit(right, Vector3.xAxis)
    
    local projected = right:Cross(up:Cross(right))
    if projected.Magnitude <= 1e-12 then
        local helper = math.abs(right.Y) < 0.999 and Vector3.yAxis or Vector3.zAxis
        projected = right:Cross(helper:Cross(right))
    end
    local secondary = safeUnit(projected, Vector3.yAxis)
    local back = safeUnit(right:Cross(secondary), Vector3.zAxis)
    secondary = safeUnit(back:Cross(right), secondary)
    return right, secondary, back
end

local function axesRot(right, up)
    local r, u, b = orthonormalAxes(right, up)
    return {
        r.X, u.X, b.X,
        r.Y, u.Y, b.Y,
        r.Z, u.Z, b.Z,
    }
end

function CFrame.fromMatrix(pos, right, up, back)
    back = back or right:Cross(up).Unit
    return cframe(pos or Vector3.zero, {
        right.X, up.X, back.X,
        right.Y, up.Y, back.Y,
        right.Z, up.Z, back.Z,
    })
end

function CFrame.lookAt(at, look, up)
    local dir = (look - at)
    local len = dir.Magnitude
    if len == 0 then dir = Vector3.new(0, 0, -1) else dir = dir / len end
    up = safeUnit(up or Vector3.yAxis, Vector3.yAxis)
    if math.abs(dir:Dot(up)) > 0.9999 then
        up = math.abs(dir.Y) < 0.9999 and Vector3.yAxis or Vector3.zAxis
    end
    local back = -dir
    local right = up:Cross(back)
    local correctedUp = back:Cross(right)
    return cframe(at, axesRot(right, correctedUp))
end

CFrame.identity = cframe(Vector3.new(0, 0, 0), rotXY(0, 0, 0))

local function mulRot(a, b)
    local r = {}
    for i = 1, 3 do
        for j = 1, 3 do
            local row = (i - 1) * 3
            r[row + j] = a[row + 1] * b[j] + a[row + 2] * b[j + 3] + a[row + 3] * b[j + 6]
        end
    end
    return r
end

local function applyRot(r, v)
    return Vector3.new(
        r[1] * v.X + r[2] * v.Y + r[3] * v.Z,
        r[4] * v.X + r[5] * v.Y + r[6] * v.Z,
        r[7] * v.X + r[8] * v.Y + r[9] * v.Z
    )
end

function CFrame.__mul(a, b)
    if isA(b, "Vector3") then return a.Position + applyRot(a, b) end
    if isA(b, "CFrame") then
        return cframe(a.Position + applyRot(a, b.Position), mulRot(a, b))
    end
    error("invalid CFrame operation")
end
function CFrame.__add(a, b)
    if not isA(b, "Vector3") then error("invalid CFrame addition") end
    return cframe(a.Position + b, { a[1], a[2], a[3], a[4], a[5], a[6], a[7], a[8], a[9] })
end
function CFrame.__sub(a, b)
    if not isA(b, "Vector3") then error("invalid CFrame subtraction") end
    return cframe(a.Position - b, { a[1], a[2], a[3], a[4], a[5], a[6], a[7], a[8], a[9] })
end
function CFrame.__eq(a, b)
    if a.Position ~= b.Position then return false end
    for i = 1, 9 do if a[i] ~= b[i] then return false end end
    return true
end
CFrame.__tostring = function(c) return ("%g, %g, %g"):format(c.Position.X, c.Position.Y, c.Position.Z) end



local CFrameMethods = {
    LookVector = function(c) return Vector3.new(-c[3], -c[6], -c[9]) end,
    RightVector = function(c) return Vector3.new(c[1], c[4], c[7]) end,
    UpVector = function(c) return Vector3.new(c[2], c[5], c[8]) end,
}


function CFrame:PointToWorldSpace(p) return self.Position + applyRot(self, p) end
function CFrame:PointToObjectSpace(p) return applyRot({ self[1], self[4], self[7], self[2], self[5], self[8], self[3], self[6], self[9] }, p - self.Position) end
function CFrame:ToWorldSpace(p) return self * p end
function CFrame:ToObjectSpace(p) return self:inverse() * p end
function CFrame:VectorToWorldSpace(v) return applyRot(self, v) end
function CFrame:VectorToObjectSpace(v) return applyRot({ self[1], self[4], self[7], self[2], self[5], self[8], self[3], self[6], self[9] }, v) end

function CFrame:GetComponents()
    return self.Position.X, self.Position.Y, self.Position.Z,
        self[1], self[2], self[3], self[4], self[5], self[6], self[7], self[8], self[9]
end
function CFrame:ToEulerAnglesXYZ()
    local cy = math.sqrt(self[1] * self[1] + self[2] * self[2])
    local y = math.atan2(self[3], cy)
    if cy > 1e-7 then
        return math.atan2(-self[6], self[9]), y, math.atan2(-self[2], self[1])
    end
    return math.atan2(self[8], self[5]), y, 0
end
function CFrame:ToEulerAnglesYXZ()
    local cx = math.sqrt(self[4] * self[4] + self[5] * self[5])
    local x = math.atan2(-self[6], cx)
    if cx > 1e-7 then
        return x, math.atan2(self[3], self[9]), math.atan2(self[4], self[5])
    end
    return x, math.atan2(-self[7], self[1]), 0
end
CFrame.ToOrientation = CFrame.ToEulerAnglesYXZ
function CFrame:inverse()
    local rt = { self[1], self[4], self[7], self[2], self[5], self[8], self[3], self[6], self[9] }
    local p = applyRot(rt, self.Position)
    return cframe(-p, rt)
end
CFrame.Inverse = CFrame.inverse
function CFrame:Orthonormalize()
    return cframe(self.Position, axesRot(self.RightVector, self.UpVector))
end
function CFrame:ToAxisAngle()
    
    
    local x, y, z, w
    local trace = self[1] + self[5] + self[9]
    if trace > 0 then
        local s = math.sqrt(trace + 1) * 2
        x, y, z, w = (self[8] - self[6]) / s, (self[3] - self[7]) / s, (self[4] - self[2]) / s, s / 4
    elseif self[1] > self[5] and self[1] > self[9] then
        local s = math.sqrt(1 + self[1] - self[5] - self[9]) * 2
        x, y, z, w = s / 4, (self[2] + self[4]) / s, (self[3] + self[7]) / s, (self[8] - self[6]) / s
    elseif self[5] > self[9] then
        local s = math.sqrt(1 + self[5] - self[1] - self[9]) * 2
        x, y, z, w = (self[2] + self[4]) / s, s / 4, (self[6] + self[8]) / s, (self[3] - self[7]) / s
    else
        local s = math.sqrt(1 + self[9] - self[1] - self[5]) * 2
        x, y, z, w = (self[3] + self[7]) / s, (self[6] + self[8]) / s, s / 4, (self[4] - self[2]) / s
    end
    if w < 0 then x, y, z, w = -x, -y, -z, -w end
    local length = math.sqrt(x * x + y * y + z * z)
    if length == 0 then return Vector3.xAxis, 0 end
    return Vector3.new(x / length, y / length, z / length), 2 * math.atan2(length, w)
end
CFrame.toAxisAngle = CFrame.ToAxisAngle
function CFrame:Lerp(o, a)
    if a == 0 then return self elseif a == 1 then return o end
    local r = mulRot({ self[1], self[4], self[7], self[2], self[5], self[8], self[3], self[6], self[9] }, o)
    local w, x, y, z
    local trace = r[1] + r[5] + r[9]
    if trace > 0 then
        local s = math.sqrt(trace + 1) * 2
        w, x, y, z = s / 4, (r[8] - r[6]) / s, (r[3] - r[7]) / s, (r[4] - r[2]) / s
    elseif r[1] > r[5] and r[1] > r[9] then
        local s = math.sqrt(1 + r[1] - r[5] - r[9]) * 2
        w, x, y, z = (r[8] - r[6]) / s, s / 4, (r[2] + r[4]) / s, (r[3] + r[7]) / s
    elseif r[5] > r[9] then
        local s = math.sqrt(1 + r[5] - r[1] - r[9]) * 2
        w, x, y, z = (r[3] - r[7]) / s, (r[2] + r[4]) / s, s / 4, (r[6] + r[8]) / s
    else
        local s = math.sqrt(1 + r[9] - r[1] - r[5]) * 2
        w, x, y, z = (r[4] - r[2]) / s, (r[3] + r[7]) / s, (r[6] + r[8]) / s, s / 4
    end
    
    
    if w < 0 then w, x, y, z = -w, -x, -y, -z end
    local angle = math.acos(math.clamp(w, -1, 1))
    if angle < 1e-8 then w, x, y, z = 1 + a * (w - 1), a * x, a * y, a * z
    else
        local scale = math.sin(a * angle) / math.sin(angle)
        w, x, y, z = math.cos(a * angle), x * scale, y * scale, z * scale
    end
    local length = math.sqrt(w * w + x * x + y * y + z * z)
    w, x, y, z = w / length, x / length, y / length, z / length
    local rotation = {
        1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
        2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
        2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
    }
    return cframe(self.Position:Lerp(o.Position, a), mulRot(self, rotation))
end

Types.CFrame = CFrame
CFrame.__index = function(self, key)
    if key == "p" then return self.Position end
    if key == "XVector" then return CFrameMethods.RightVector(self) end
    if key == "YVector" then return CFrameMethods.UpVector(self) end
    if key == "ZVector" then return Vector3.new(self[3], self[6], self[9]) end
    local m = CFrameMethods[key]
    if m then return m(self) end
    if key == "X" then return self.Position.X end
    if key == "Y" then return self.Position.Y end
    if key == "Z" then return self.Position.Z end
    if key == "Rotation" then return cframe(Vector3.zero, { self[1], self[2], self[3], self[4], self[5], self[6], self[7], self[8], self[9] }) end
    return CFrame[key]
end

Types.orthonormalAxes = orthonormalAxes


local Color3 = {}
Color3.__index = Color3
tag(Color3, "Color3")

function Color3.new(r, g, b)
    return setmetatable({ R = r or 0, G = g or 0, B = b or 0 }, Color3)
end
function Color3.fromRGB(r, g, b)
    for index, value in ipairs({ r, g, b }) do
        if type(value) ~= "number" or value < 0 or value > 255 then
            error(("invalid argument #%d to 'fromRGB' (number between 0 and 255 expected)"):format(index), 2)
        end
    end
    return Color3.new(r / 255, g / 255, b / 255)
end
function Color3.fromHex(hex)
    hex = tostring(hex):gsub("#", "")
    return Color3.new(
        (tonumber(hex:sub(1, 2), 16) or 0) / 255,
        (tonumber(hex:sub(3, 4), 16) or 0) / 255,
        (tonumber(hex:sub(5, 6), 16) or 0) / 255)
end
function Color3.fromHSV(h, s, v)
    h = h % 1
    local i = math.floor(h * 6)
    local f = h * 6 - i
    local p, q, t = v * (1 - s), v * (1 - f * s), v * (1 - (1 - f) * s)
    local r, g, b
    if i == 0 then r, g, b = v, t, p
    elseif i == 1 then r, g, b = q, v, p
    elseif i == 2 then r, g, b = p, v, t
    elseif i == 3 then r, g, b = p, q, v
    elseif i == 4 then r, g, b = t, p, v
    else r, g, b = v, p, q end
    return Color3.new(r, g, b)
end
function Color3.__eq(a, b) return a.R == b.R and a.G == b.G and a.B == b.B end
Color3.__tostring = function(c) return ("%g, %g, %g"):format(c.R, c.G, c.B) end
function Color3:ToHex()
    return ("%02X%02X%02X"):format(
        math.floor(self.R * 255 + 0.5),
        math.floor(self.G * 255 + 0.5),
        math.floor(self.B * 255 + 0.5))
end
function Color3:ToHSV()
    local high, low = math.max(self.R, self.G, self.B), math.min(self.R, self.G, self.B)
    local delta = high - low
    local hue = 0
    if delta ~= 0 then
        if high == self.R then hue = ((self.G - self.B) / delta) % 6
        elseif high == self.G then hue = (self.B - self.R) / delta + 2
        else hue = (self.R - self.G) / delta + 4 end
        hue /= 6
    end
    return hue, high == 0 and 0 or delta / high, high
end
function Color3:ToVector3() return Vector3.new(self.R, self.G, self.B) end
function Color3:Lerp(o, a) return Color3.new(self.R + (o.R - self.R) * a, self.G + (o.G - self.G) * a, self.B + (o.B - self.B) * a) end

Types.Color3 = Color3

local Color3uint8 = {}
Color3uint8.__index = Color3uint8
tag(Color3uint8, "Color3uint8")
function Color3uint8.new(r, g, b) return setmetatable({ R = r or 0, G = g or 0, B = b or 0 }, Color3uint8) end
function Color3uint8.fromRGB(r, g, b) return Color3uint8.new(r, g, b) end
Types.Color3uint8 = Color3uint8


local UDim = {}
UDim.__index = UDim
tag(UDim, "UDim")
function UDim.new(scale, offset) return setmetatable({ Scale = scale or 0, Offset = offset or 0 }, UDim) end
function UDim.__eq(a, b) return a.Scale == b.Scale and a.Offset == b.Offset end
Types.UDim = UDim

local UDim2 = {}
UDim2.__index = UDim2
tag(UDim2, "UDim2")
function UDim2.new(xscale, xoffset, yscale, yoffset)
    return setmetatable({ X = UDim.new(xscale, xoffset), Y = UDim.new(yscale, yoffset) }, UDim2)
end
function UDim2.fromScale(xs, ys) return UDim2.new(xs, 0, ys, 0) end
function UDim2.fromOffset(xo, yo) return UDim2.new(0, xo, 0, yo) end
function UDim2.fromScaleOffset(xs, xo, ys, yo) return UDim2.new(xs, xo, ys, yo) end
function UDim2.__eq(a, b) return a.X == b.X and a.Y == b.Y end
function UDim2.__add(a, b)
    return UDim2.new(a.X.Scale + b.X.Scale, a.X.Offset + b.X.Offset,
        a.Y.Scale + b.Y.Scale, a.Y.Offset + b.Y.Offset)
end
function UDim2.__sub(a, b)
    return UDim2.new(a.X.Scale - b.X.Scale, a.X.Offset - b.X.Offset,
        a.Y.Scale - b.Y.Scale, a.Y.Offset - b.Y.Offset)
end
Types.UDim2 = UDim2


local Rect = {}
Rect.__index = Rect
tag(Rect, "Rect")
function Rect.new(x, y, maxX, maxY)
    local lo, hi
    if isA(x, "Vector2") and isA(y, "Vector2") then lo, hi = x, y
    else lo, hi = Vector2.new(x or 0, y or 0), Vector2.new(maxX or 0, maxY or 0) end
    lo, hi = Vector2.new(math.min(lo.X, hi.X), math.min(lo.Y, hi.Y)),
        Vector2.new(math.max(lo.X, hi.X), math.max(lo.Y, hi.Y))
    return setmetatable({ Min = lo, Max = hi, Width = hi.X - lo.X, Height = hi.Y - lo.Y }, Rect)
end
function Rect.__eq(a, b) return a.Min == b.Min and a.Max == b.Max end
function Rect.__tostring(r) return tostring(r.Min) .. ", " .. tostring(r.Max) end
Types.Rect = Rect


local Region3 = {}
Region3.__index = Region3
tag(Region3, "Region3")
function Region3.new(x, y, z, x2, y2, z2)
    local lo, hi
    if isA(x, "Vector3") and isA(y, "Vector3") then
        lo, hi = x, y
    else
        lo = Vector3.new(x or 0, y or 0, z or 0)
        hi = Vector3.new(x2 or 0, y2 or 0, z2 or 0)
    end
    return table.freeze(setmetatable({ CFrame = CFrame.new((lo + hi) / 2), Size = hi - lo }, Region3))
end
function Region3:ExpandToGrid(resolution)
    resolution = numberArg(resolution)
    if resolution <= 0 or resolution == math.huge or resolution ~= resolution then
        error("resolution must be a finite positive number", 2)
    end
    local lo, hi = self.CFrame.Position - self.Size / 2, self.CFrame.Position + self.Size / 2
    local function lower(v) return math.floor(v / resolution) * resolution end
    local function upper(v) return math.ceil(v / resolution) * resolution end
    return Region3.new(Vector3.new(lower(lo.X), lower(lo.Y), lower(lo.Z)),
        Vector3.new(upper(hi.X), upper(hi.Y), upper(hi.Z)))
end
function Region3.__eq(a, b) return a.CFrame == b.CFrame and a.Size == b.Size end
Types.Region3 = Region3


local Ray = {}
Ray.__index = Ray
tag(Ray, "Ray")
function Ray.new(origin, direction) return setmetatable({ Origin = origin, Direction = direction }, Ray) end
Types.Ray = Ray


local NumberRange = {}
NumberRange.__index = NumberRange
tag(NumberRange, "NumberRange")
function NumberRange.new(min, max)
    min = numberArg(min, 0)
    max = numberArg(max, min)
    if min > max then error("NumberRange: minimum must not exceed maximum", 2) end
    return table.freeze(setmetatable({ Min = min, Max = max }, NumberRange))
end
function NumberRange.__eq(a, b) return a.Min == b.Min and a.Max == b.Max end
NumberRange.__tostring = function(r) return ("%g %g "):format(r.Min, r.Max) end
Types.NumberRange = NumberRange


local NumberSequenceKeypoint = {}
NumberSequenceKeypoint.__index = NumberSequenceKeypoint
tag(NumberSequenceKeypoint, "NumberSequenceKeypoint")
function NumberSequenceKeypoint.new(time, value, envelope)
    return setmetatable({ Time = time or 0, Value = value or 0, Envelope = envelope or 0 }, NumberSequenceKeypoint)
end
NumberSequenceKeypoint.__tostring = function(k)
    return ("%g %.6f %g "):format(k.Time, k.Value, k.Envelope)
end
Types.NumberSequenceKeypoint = NumberSequenceKeypoint

local NumberSequence = {}
NumberSequence.__index = NumberSequence
tag(NumberSequence, "NumberSequence")
function NumberSequence.new(a, b)
    local keys = {}
    if type(a) == "table" and a[1] then
        for _, k in ipairs(a) do
            table.insert(keys, NumberSequenceKeypoint.new(k.Time, k.Value, k.Envelope))
        end
    else
        local first = numberArg(a, 0)
        local last = numberArg(b, first)
        table.insert(keys, NumberSequenceKeypoint.new(0, first, 0))
        table.insert(keys, NumberSequenceKeypoint.new(1, last, 0))
    end
    return setmetatable({ Keypoints = keys }, NumberSequence)
end
Types.NumberSequence = NumberSequence


local BrickColor = {}
BrickColor.__index = BrickColor
tag(BrickColor, "BrickColor")
local BRICK_COLORS = {
    ["Really red"] = { Number = 21, Color = { 1, 0, 0 } },
    ["Bright red"] = { Number = 21, Color = { 0.77, 0.16, 0.11 } },
    ["Really blue"] = { Number = 23, Color = { 0, 0, 1 } },
    ["Bright blue"] = { Number = 23, Color = { 0.05, 0.41, 0.67 } },
    ["Medium stone grey"] = { Number = 194, Color = { 0.64, 0.64, 0.64 } },
    ["Dark stone grey"] = { Number = 199, Color = { 0.39, 0.39, 0.39 } },
    ["White"] = { Number = 1, Color = { 0.96, 0.96, 0.96 } },
    ["Black"] = { Number = 26, Color = { 0.11, 0.11, 0.11 } },
    ["Lime green"] = { Number = 119, Color = { 0.65, 0.8, 0.24 } },
    ["Bright green"] = { Number = 37, Color = { 0.29, 0.69, 0.24 } },
    ["Bright yellow"] = { Number = 24, Color = { 0.96, 0.8, 0.12 } },
}
function BrickColor.new(name, color)
    local entry = type(name) == "string" and BRICK_COLORS[name] or nil
    local c = entry and entry.Color or nil
    return setmetatable({
        Name = type(name) == "string" and name or "Medium stone grey",
        Number = entry and entry.Number or 194,
        Color = color or (c and Color3.new(c[1], c[2], c[3])) or Color3.new(0.64, 0.64, 0.64),
    }, BrickColor)
end
function BrickColor.palette(n)
    for name, e in pairs(BRICK_COLORS) do
        if e.Number == n then
            return BrickColor.new(name)
        end
    end
    return BrickColor.new("Medium stone grey")
end
BrickColor.__tostring = function(b) return b.Name end
Types.BrickColor = BrickColor


local function int16(v) return math.floor(v + 0.5) end
local Vector3int16 = {}
Vector3int16.__index = Vector3int16
tag(Vector3int16, "Vector3int16")
function Vector3int16.new(x, y, z)
    return setmetatable({ X = int16(x or 0), Y = int16(y or 0), Z = int16(z or 0) }, Vector3int16)
end
function Vector3int16.__eq(a, b) return a.X == b.X and a.Y == b.Y and a.Z == b.Z end
function Vector3int16.__add(a, b) return Vector3int16.new(a.X + b.X, a.Y + b.Y, a.Z + b.Z) end
function Vector3int16.__sub(a, b) return Vector3int16.new(a.X - b.X, a.Y - b.Y, a.Z - b.Z) end
Types.Vector3int16 = Vector3int16

local Vector2int16 = {}
Vector2int16.__index = Vector2int16
tag(Vector2int16, "Vector2int16")
function Vector2int16.new(x, y)
    return setmetatable({ X = int16(x or 0), Y = int16(y or 0) }, Vector2int16)
end
function Vector2int16.__eq(a, b) return a.X == b.X and a.Y == b.Y end
function Vector2int16.__add(a, b) return Vector2int16.new(a.X + b.X, a.Y + b.Y) end
function Vector2int16.__sub(a, b) return Vector2int16.new(a.X - b.X, a.Y - b.Y) end
Types.Vector2int16 = Vector2int16


local Axes = {}
Axes.__index = Axes
tag(Axes, "Axes")
function Axes.new(...)
    local set = {}
    for i = 1, select("#", ...) do
        local item = select(i, ...)
        set[tostring(item)] = item
        set[#set + 1] = item
    end
    return setmetatable(set, Axes)
end
Types.Axes = Axes

local Faces = {}
Faces.__index = Faces
tag(Faces, "Faces")
function Faces.new(...)
    local set = {}
    for i = 1, select("#", ...) do
        local item = select(i, ...)
        set[tostring(item)] = item
        set[#set + 1] = item
    end
    return setmetatable(set, Faces)
end
Types.Faces = Faces

local PhysicalProperties = {}
PhysicalProperties.__index = PhysicalProperties
tag(PhysicalProperties, "PhysicalProperties")
function PhysicalProperties.new(density, friction, elasticity, frictionWeight, elasticityWeight)
    return setmetatable({
        Density = density or 0.7,
        Friction = friction or 0.3,
        Elasticity = elasticity or 0.5,
        FrictionWeight = frictionWeight or 1,
        ElasticityWeight = elasticityWeight or 1,
    }, PhysicalProperties)
end
Types.PhysicalProperties = PhysicalProperties

local ColorSequenceKeypoint = {}
ColorSequenceKeypoint.__index = ColorSequenceKeypoint
tag(ColorSequenceKeypoint, "ColorSequenceKeypoint")
function ColorSequenceKeypoint.new(time, color)
    return setmetatable({ Time = time or 0, Value = color or Color3.new(1, 1, 1) }, ColorSequenceKeypoint)
end
Types.ColorSequenceKeypoint = ColorSequenceKeypoint

local ColorSequence = {}
ColorSequence.__index = ColorSequence
tag(ColorSequence, "ColorSequence")
function ColorSequence.new(a, b)
    local keys = {}
    if type(a) == "table" and a[1] then
        for _, k in ipairs(a) do
            table.insert(keys, ColorSequenceKeypoint.new(k.Time, k.Value))
        end
    else
        table.insert(keys, ColorSequenceKeypoint.new(0, a or Color3.new(1, 1, 1)))
        table.insert(keys, ColorSequenceKeypoint.new(1, b or a or Color3.new(1, 1, 1)))
    end
    return setmetatable({ Keypoints = keys }, ColorSequence)
end
Types.ColorSequence = ColorSequence


local TweenInfo = {}
TweenInfo.__index = TweenInfo
tag(TweenInfo, "TweenInfo")
function TweenInfo.new(time, easingStyle, easingDirection, repeatCount, reverses, delay)
    if type(repeatCount) == "number" and repeatCount > 2147483647 then repeatCount = -2147483648 end
    return setmetatable({
        Time = time or 1,
        EasingStyle = easingStyle,
        EasingDirection = easingDirection,
        RepeatCount = repeatCount or 0,
        Reverses = reverses or false,
        DelayTime = delay or 0,
    }, TweenInfo)
end
TweenInfo.__tostring = function(t) return ("Time:%g"):format(t.Time) end
Types.TweenInfo = TweenInfo


local randomReadonly = function() return false end
local Random, isRandom, randomMethods = makeRandom(Vector3.new, function(t) return randomReadonly(t) end)
Types.setRandomReadonlyCheck = function(check) randomReadonly = check end
Types.Random, Types.randomMethods = Random, randomMethods


local dateClock = function() return os.time() * 1000 end
local DateTime, isDateTime, dateMethods = makeDateTime(function() return dateClock() end)
Types.DateTime, Types.dateMethods = DateTime, dateMethods
Types.setDateTimeClock = function(clock) dateClock = clock end
Types.valueType = function(value)
    if isRandom(value) then return "Random" end
    if isDateTime(value) then return "DateTime" end
    return VALUE_TYPES[value]
end


local EnumItem = {}
Types.EnumItem = EnumItem
EnumItem.__index = EnumItem
tag(EnumItem, "EnumItem")
EnumItem.__tostring = function(e) return "Enum." .. tostring(e.EnumType) .. "." .. e.Name end

local EnumMeta = tag({}, "Enum")
local ENUM_NAMES = setmetatable({}, { __mode = "k" })
EnumMeta.__tostring = function(enum) return ENUM_NAMES[enum] or "Enum" end
local ENUM_FUNCTION_NAMES = setmetatable({}, { __mode = "k" })
local ENUM_ALIASES = {}
Types.nativeFunctionName = function(fn) return ENUM_FUNCTION_NAMES[fn] end
EnumMeta.__index = function(t, k)
    if k == "GetEnumItems" or k == "FromName" or k == "FromValue" then
        local fn = function(self, value)
            if type(self) ~= "table" or getmetatable(self) ~= EnumMeta then error("Enum expected", 2) end
            if k == "FromName" then
                if type(value) ~= "string" then error("string expected", 2) end
                return rawget(self, value) or rawget(self, (ENUM_ALIASES[ENUM_NAMES[self]] or {})[value] or "")
            elseif k == "FromValue" then
                if type(value) ~= "number" then error("number expected", 2) end
                for _, item in pairs(self) do
                    if type(item) == "table" and item.Value == value then return item end
                end
                return nil
            end
            local out = {}
            for _, item in pairs(self) do table.insert(out, item) end
            if type(out[1]) == "table" then table.sort(out, function(a, b) return a.Value < b.Value end) end
            return out
        end
        ENUM_FUNCTION_NAMES[fn] = k
        return fn
    end
    local canonical = (ENUM_ALIASES[ENUM_NAMES[t]] or {})[k]
    if canonical then return rawget(t, canonical) end
    return nil
end

local enumDefs = {
    KeyCode = {
        Unknown = 0, A = 65, B = 66, C = 67, D = 68, E = 69, F = 70, G = 71, H = 72, I = 73, J = 74,
        K = 75, L = 76, M = 77, N = 78, O = 79, P = 80, Q = 81, R = 82, S = 83, T = 84, U = 85,
        V = 86, W = 87, X = 88, Y = 89, Z = 90,
        Zero = 48, One = 49, Two = 50, Three = 51, Four = 52, Five = 53, Six = 54, Seven = 55,
        Eight = 56, Nine = 57,
        Space = 32, Enter = 13, Escape = 27, Tab = 9, Backspace = 8,
        Left = 37, Up = 38, Right = 39, Down = 40,
        LeftShift = 304, RightShift = 303, LeftControl = 305, RightControl = 306,
        LeftAlt = 308, RightAlt = 307,
    },
    UserInputType = {
        None = 0, MouseButton1 = 1, MouseButton2 = 2, MouseButton3 = 3, MouseWheel = 4,
        MouseMovement = 5, Touch = 6, Gamepad1 = 7, Focus = 8, Acceleration = 9,
        Gyro = 10, KeyCode = 11, Text = 12,
    },
    SensorMode = { Floor = 0, Ladder = 1 },
    CreatorType = { User = 0, Group = 1 },
    Genre = { All = 0 },
    QualityLevel = { Automatic = 0, Level01 = 1, Level02 = 2, Level03 = 3, Level04 = 4, Level05 = 5, Level06 = 6, Level07 = 7, Level08 = 8, Level09 = 9, Level10 = 10 },
    HumanoidStateType = { Running = 0, Freefall = 1, Flying = 2, Jumping = 3 },
    MouseButton1 = { LeftButton = 1, RightButton = 2, MiddleButton = 3 },
    MouseBehavior = { Default = 0, LockCursor = 1, Center = 2 },
    CameraType = { Fixed = 0, Watch = 1, Track = 2, Follow = 3, Custom = 4, Scriptable = 5, Attach = 6 },
    CameraPanMode = { Classic = 0, EdgeBump = 1 },
    JointCreationMode = { All = 0, Surface = 1, None = 2 },
    PartType = {
        Block = 1, Ball = 2, Cylinder = 3, Mesh = 4, Wedge = 5, Union = 6, Truss = 7,
        Corner = 8, Spawn = 9, Seat = 10, WedgePart = 11, UnionOperation = 12,
    },
    Material = {
        Plastic = 256, Wood = 512, Slate = 768, Concrete = 896, CorrodedMetal = 1024,
        DiamondPlate = 1280, Foil = 1536, Grass = 1792, Ice = 2048, Marble = 2304,
        Granite = 2560, Brick = 2816, Pebble = 3072, Sand = 3328, Fabric = 3584,
        SmoothPlastic = 3840, Metal = 4096, WoodPlanks = 4352, Cobblestone = 4608,
        Rock = 4864, Sandstone = 5120, Fiber = 5376,
        Air = 1793, Water = 2049, Glacier = 3073,
    },
    SurfaceType = {
        Top = 0, Bottom = 1, Left = 2, Right = 3, Front = 4, Back = 5,
        Smooth = 6, SmoothTop = 7, SmoothBottom = 8, SmoothLeft = 9, SmoothRight = 10,
        SmoothFront = 11, SmoothBack = 12, Studs = 13, Inlet = 14, Outlet = 15,
    },
    EasingStyle = {
        Linear = 0, Sine = 1, Back = 2, Quad = 3, Quart = 4, Quint = 5, Bounce = 6,
        Elastic = 7, Exponential = 8, Circular = 9, Curve = 10,
    },
    EasingDirection = { In = 0, Out = 1, InOut = 2 },
    RenderPriority = { Default = 0, First = 1, Last = 127, FirstTrim = -1, LastTrim = -2 },
    NormalId = {
        Top = 0, Bottom = 1, Left = 2, Right = 3, Front = 4, Back = 5,
        TopLeft = 6, TopRight = 7, BottomLeft = 8, BottomRight = 9,
    },
    Direction = { Left = 0, Right = 1, Up = 2, Down = 3 },
    Orientation = { Landscape = 0, Portrait = 1 },
    SortOrder = { Name = 0, Custom = 1, Random = 2, LayoutOrder = 3 },
    ItemType = {
        Head = 1, Torso = 2, LeftArm = 3, RightArm = 4, LeftLeg = 5, RightLeg = 6, Tool = 7,
        Accessory = 8, BodyPart = 9, Hat = 10, Backpack = 11, Shirt = 12, Pants = 13,
        ShirtGraphic = 14, CharacterMesh = 15, PantsAccessory = 16, HatAccessory = 17,
        AudioPlayer = 18, VideoFrame = 19, LayerCollector = 20,
    },
    Font = {
        Legacy = 0, SourceSans = 1, Bodoni = 2, Garamond = 3, Cartoon = 4, Code = 5,
        Highway = 6, SciFi = 7, Arcade = 8, Fantasy = 9, Antique = 10, Gotham = 11,
        GothamSemibold = 12, GothamBold = 13, AmaticSC = 14, Bangers = 15, Creepster = 16,
        DenkOne = 17, Fondamento = 18, FredokaOne = 19, GrenzeGotisch = 20, IndieFlower = 21,
        JosefinSans = 22, Jura = 23, Kalam = 24, LuckiestGuy = 25, Merriweather = 26,
        Michroma = 27, Noble = 28, Nunito = 29, Oswald = 30, PatrickHand = 31,
        PermanentMarker = 32, Roboto = 33, SpecialElite = 34, TitilliumWeb = 35, Ubuntu = 36,
    },
    FontWeight = { Thin = 1, ExtraLight = 2, Light = 3, Regular = 4, Medium = 5, SemiBold = 6, Bold = 7, ExtraBold = 8, Heavy = 9 },
    FontStyle = { Normal = 0, Italic = 1 },
    ThumbnailType = { HeadShot = 0, AvatarBust = 1, AvatarThumbnail = 2, AssetHeadShot = 3, AssetAvatarBust = 4, AssetAvatarThumbnail = 5 },
    ScaleType = { Stretch = 0, Slice = 1, Tile = 2, Fit = 3, Crop = 4 },
    TextXAlignment = { Left = 0, Center = 1, Right = 2 },
    TextYAlignment = { Top = 0, Center = 1, Bottom = 2 },
    TextTruncate = { None = 0, AtEnd = 1 },
    AccessoryType = {
        Unknown = 0, Hat = 1, Hair = 2, Face = 3, Neck = 4, Shoulder = 5, Front = 6,
        Back = 7, Waist = 8, TShirt = 9, Shirt = 10, Pants = 11, Jacket = 12, Sweater = 13,
        Shorts = 14, LeftShoe = 15, RightShoe = 16, DressSkirt = 17, Eyebrow = 18, Eyelash = 19,
    },
    PathfindingAction = { Jump = 0, Walk = 1, Swim = 2, Custom = 3 },
    PlayerConnectionState = { Connected = 0, Connecting = 1, Reconnecting = 2, Disconnected = 3 },
    HumanoidRigType = { R6 = 0, R15 = 1, R6WithoutHead = 2 },
    MembershipType = { None = 0, BuildersClub = 1, TurboBuildersClub = 2, OutrageousBuildersClub = 3, Premium = 4 },
    FillDirection = { Horizontal = 1, Vertical = 2 },
    ZIndexBehavior = { Global = 0, Sibling = 1 },
    DeviceType = { None = 0, Computer = 1, Console = 2, Mobile = 3, VR = 4 },
    ElasticBehavior = { WhenScrollable = 0, Always = 1, Never = 2, WhenResizable = 3 },
    AutomaticCanvasSize = { None = 0, X = 1, Y = 2 },
    ScrollingDirection = { X = 0, Y = 1, XY = 2 },
    Axis = { X = 0, Y = 1, Z = 2 },
    SizeConstraint = { RelativeXY = 0, RelativeXX = 1, RelativeYY = 2 },
    Udim = { Height = 0, Width = 1 },
    TextWrapped = { False = 0, True = 1 },
    AspectType = { FitWithinMaxSize = 0, ScaleWithParentSize = 1 },
    EnumType = { Standard = 0 },
}

local Enum = {}
Enum = setmetatable(Enum, {
    __index = function(t, name)
        local def = enumDefs[name]
        if not def then return nil end
        local items = {}
        for itemName, value in pairs(def) do
            items[itemName] = setmetatable({ Name = itemName, Value = value }, EnumItem)
        end
        for _, item in pairs(items) do item.EnumType = items; table.freeze(item) end
        setmetatable(items, EnumMeta)
        ENUM_NAMES[items] = name
        table.freeze(items)
        rawset(t, name, items)
        return items
    end,
})

Enum.GetEnums = function()
    local out = {}
    for name in pairs(enumDefs) do table.insert(out, Enum[name]) end
    return out
end

Types.Enum = Enum





function Types.applyReflection(reflection, aliases)
    if type(reflection) ~= "table" then return end
    Types.ReflectionVersion = reflection.version
    ENUM_ALIASES = aliases or {}
    for enumName, reflectedItems in pairs(reflection.enums or {}) do
        local target = {}
        enumDefs[enumName] = target
        for itemName, value in pairs(reflectedItems) do target[itemName] = value end
        
        rawset(Enum, enumName, nil)
    end
end


local Region3int16 = tag({}, "Region3int16")
Region3int16.__index = Region3int16
function Region3int16.new(minimum, maximum)
    vectorArg(minimum, "Vector3int16"); vectorArg(maximum, "Vector3int16")
    return table.freeze(setmetatable({ Min = minimum, Max = maximum }, Region3int16))
end
Region3int16.__eq = function(a, b) return a.Min == b.Min and a.Max == b.Max end
Types.Region3int16 = Region3int16

local QUERY_VALUES = setmetatable({}, { __mode = "k" })
Types.queryParamsData = function(value, name)
    local data = QUERY_VALUES[value]
    if data and data.type == name then return data end
    return nil
end
local function queryParams(name, overlap)
    local mt = tag({}, name)
    local arrays = { FilterDescendantsInstances = true, IncludeInstances = true, ExcludeInstances = true }
    local function copyInstances(value)
        if type(value) ~= "table" then error("array of Instances expected", 3) end
        local copy = {}
        for i, instance in ipairs(value) do
            if type(instance) ~= "table" or not rawget(instance, "__class") then error("Instance expected", 3) end
            copy[i] = instance
        end
        return copy
    end
    mt.__index = function(self, key)
        local data = QUERY_VALUES[self]
        if arrays[key] then return data[key] and table.clone(data[key]) or nil end
        if data[key] ~= nil and key ~= "type" then return data[key] end
        if key == "AddToFilter" then return mt.AddToFilter end
        error(tostring(key) .. " is not a valid member of " .. name, 2)
    end
    mt.__newindex = function(self, key, value)
        local data = QUERY_VALUES[self]
        if arrays[key] then
            if value == nil and key ~= "FilterDescendantsInstances" then data[key] = nil
            else data[key] = copyInstances(value) end
            return
        end
        if key == "FilterType" then
            if not isA(value, "EnumItem") or value.EnumType ~= Enum.RaycastFilterType then error("RaycastFilterType expected", 2) end
        elseif key == "CollisionGroup" then
            if type(value) ~= "string" then error("string expected", 2) end
        elseif key == "RespectCanCollide" or key == "BruteForceAllSlow" or (key == "IgnoreWater" and not overlap) then
            if type(value) ~= "boolean" then error("boolean expected", 2) end
        elseif (overlap and (key == "MaxParts" or key == "Tolerance"))
            or (not overlap and (key == "Margin" or key == "SizeGradient")) then
            if type(value) ~= "number" or value ~= value or math.abs(value) == math.huge then error("finite number expected", 2) end
            if key == "Tolerance" then value = math.clamp(value, 0, 0.05)
            elseif key == "MaxParts" then value = math.max(0, math.floor(value))
            elseif value < (key == "SizeGradient" and -1 or 0) then error("value out of range", 2) end
        else error(tostring(key) .. " is not a valid member of " .. name, 2) end
        data[key] = value
    end
    function mt.new()
        local data = { type = name, FilterDescendantsInstances = {}, FilterType = Enum.RaycastFilterType.Exclude,
            CollisionGroup = "Default", RespectCanCollide = false, BruteForceAllSlow = false }
        if overlap then data.MaxParts = 0; data.Tolerance = 0
        else data.IgnoreWater = false; data.Margin = 0; data.SizeGradient = 0 end
        local value = setmetatable({}, mt)
        QUERY_VALUES[value] = data
        return value
    end
    function mt:AddToFilter(instances)
        local data = QUERY_VALUES[self]
        if not data or data.type ~= name then error(name .. " expected", 2) end
        if type(instances) ~= "table" then error("Instance or array of Instances expected", 2) end
        local added = copyInstances(rawget(instances, "__class") and { instances } or instances)
        local result = table.clone(data.FilterDescendantsInstances)
        for _, instance in ipairs(added) do result[#result + 1] = instance end
        data.FilterDescendantsInstances = result
    end
    return mt
end
Types.RaycastParams = queryParams("RaycastParams", false)
Types.OverlapParams = queryParams("OverlapParams", true)

local PathWaypoint = tag({}, "PathWaypoint")
PathWaypoint.__index = PathWaypoint
function PathWaypoint.new(position, action, label)
    vectorArg(position, "Vector3")
    action = action or Enum.PathWaypointAction.Walk
    if not isA(action, "EnumItem") or action.EnumType ~= Enum.PathWaypointAction then error("PathWaypointAction expected", 2) end
    if label ~= nil and type(label) ~= "string" then error("string expected", 2) end
    return table.freeze(setmetatable({ Position = position, Action = action, Label = label or "" }, PathWaypoint))
end
Types.PathWaypoint = PathWaypoint

for _, name in ipairs({ "FloatCurveKey", "RotationCurveKey" }) do
    local mt = tag({}, name)
    mt.__index = mt
    function mt.new(time, value, interpolation)
        time = numberArg(time)
        if name == "FloatCurveKey" then value = numberArg(value) else vectorArg(value, "CFrame") end
        interpolation = interpolation or Enum.KeyInterpolationMode.Linear
        if not isA(interpolation, "EnumItem") or interpolation.EnumType ~= Enum.KeyInterpolationMode then
            error("KeyInterpolationMode expected", 2)
        end
        return setmetatable({ Time = time, Value = value, Interpolation = interpolation,
            LeftTangent = name == "FloatCurveKey" and 0 or nil,
            RightTangent = name == "FloatCurveKey" and 0 or nil }, mt)
    end
    Types[name] = mt
end

local CatalogSearchParams = tag({}, "CatalogSearchParams")
CatalogSearchParams.__index = CatalogSearchParams
function CatalogSearchParams.new()
    return setmetatable({ SearchKeyword = "", MinPrice = 0, MaxPrice = 2147483647,
        SortType = Enum.CatalogSortType.Relevance, SortAggregation = Enum.CatalogSortAggregation.AllTime,
        CategoryFilter = Enum.CatalogCategoryFilter.None, SalesTypeFilter = Enum.SalesTypeFilter.All,
        BundleTypes = {}, AssetTypes = {}, CreatorName = "", CreatorId = 0,
        CreatorType = Enum.CreatorType.User, IncludeOffSale = false, Limit = 30 }, CatalogSearchParams)
end
Types.CatalogSearchParams = CatalogSearchParams

local DockWidgetPluginGuiInfo = tag({}, "DockWidgetPluginGuiInfo")
DockWidgetPluginGuiInfo.__index = DockWidgetPluginGuiInfo
function DockWidgetPluginGuiInfo.new(state, enabled, overrideRestore, width, height, minWidth, minHeight)
    if not isA(state, "EnumItem") or state.EnumType ~= Enum.InitialDockState then error("InitialDockState expected", 2) end
    return table.freeze(setmetatable({ InitialDockState = state, InitialEnabled = enabled == true,
        InitialEnabledShouldOverrideRestore = overrideRestore == true, FloatingXSize = numberArg(width, 0),
        FloatingYSize = numberArg(height, 0), MinWidth = numberArg(minWidth, 0), MinHeight = numberArg(minHeight, 0) }, DockWidgetPluginGuiInfo))
end
Types.DockWidgetPluginGuiInfo = DockWidgetPluginGuiInfo
Types.CoordinateFrame = CFrame

local Content = tag({}, "Content")
local CONTENT_VALUES = setmetatable({}, { __mode = "k" })
Content.__index = function(self, key)
    local value = CONTENT_VALUES[self]
    if key == "SourceType" then return Enum.ContentSourceType[value.kind] end
    if key == "Uri" then return value.uri end
    if key == "Object" then return value.object end
    return rawget(Content, key)
end
local function contentValue(kind, uri, object)
    local result = table.freeze(setmetatable({}, Content))
    CONTENT_VALUES[result] = { kind = kind, uri = uri, object = object }
    return result
end
Content.none = contentValue("None")
function Content.fromUri(uri)
    if type(uri) ~= "string" then error("string expected", 2) end
    return uri == "" and Content.none or contentValue("Uri", uri)
end
function Content.fromAssetId(assetId)
    if type(assetId) ~= "number" or assetId ~= assetId or math.abs(assetId) == math.huge then
        error("finite number expected", 2)
    end
    return assetId == 0 and Content.none or Content.fromUri("rbxassetid://" .. tostring(assetId))
end
function Content.fromObject(object)
    if type(object) ~= "table" or not rawget(object, "__class") then error("Object expected", 2) end
    return contentValue("Object", nil, object)
end
Content.__eq = function(a, b)
    local left, right = CONTENT_VALUES[a], CONTENT_VALUES[b]
    return left ~= nil and right ~= nil and left.kind == right.kind and left.uri == right.uri and left.object == right.object
end
Types.Content = Content


local SecurityCapabilities = tag({}, "SecurityCapabilities")
SecurityCapabilities.__index = SecurityCapabilities
local CAPABILITY_SETS = setmetatable({}, { __mode = "k" })
local function capabilityArguments(...)
    local result = {}
    for i = 1, select("#", ...) do
        local value = select(i, ...)
        if CAPABILITY_SETS[value] then
            for capability in pairs(CAPABILITY_SETS[value]) do result[capability] = true end
        elseif isA(value, "EnumItem") and value.EnumType == Enum.SecurityCapability then result[value] = true
        else error("SecurityCapability or SecurityCapabilities expected", 3) end
    end
    return result
end
local function capabilitySet(items)
    local value = table.freeze(setmetatable({}, SecurityCapabilities))
    CAPABILITY_SETS[value] = items
    return value
end
function SecurityCapabilities.new(...) return capabilitySet(capabilityArguments(...)) end
function SecurityCapabilities.fromCurrent()
    return capabilitySet(capabilityArguments(table.unpack(Enum.SecurityCapability:GetEnumItems())))
end
function SecurityCapabilities:Add(...)
    local result = table.clone(assert(CAPABILITY_SETS[self], "SecurityCapabilities expected"))
    for item in pairs(capabilityArguments(...)) do result[item] = true end
    return capabilitySet(result)
end
function SecurityCapabilities:Remove(...)
    local result = table.clone(assert(CAPABILITY_SETS[self], "SecurityCapabilities expected"))
    for item in pairs(capabilityArguments(...)) do result[item] = nil end
    return capabilitySet(result)
end
function SecurityCapabilities:Contains(...)
    local items = assert(CAPABILITY_SETS[self], "SecurityCapabilities expected")
    for item in pairs(capabilityArguments(...)) do if not items[item] then return false end end
    return true
end
SecurityCapabilities.__eq = function(a, b)
    local left, right = CAPABILITY_SETS[a], CAPABILITY_SETS[b]
    if not left or not right then return false end
    for item in pairs(left) do if not right[item] then return false end end
    for item in pairs(right) do if not left[item] then return false end end
    return true
end
Types.SecurityCapabilities = SecurityCapabilities

local Font = {}
Font.__index = Font
tag(Font, "Font")
function Font.new(family, weight, style)
    return setmetatable({
        Family = family or Enum.Font.SourceSans,
        Weight = weight or Enum.FontWeight.Regular,
        Style = style or Enum.FontStyle.Normal,
        Face = "rbxasset://fonts/families/SourceSansPro.json",
    }, Font)
end
Types.Font = Font





local vectorLib = {}
for key, value in pairs(vector) do vectorLib[key] = value end
Types.vector = vectorLib

Types.tag = tag
Types.isA = isA

return Types
