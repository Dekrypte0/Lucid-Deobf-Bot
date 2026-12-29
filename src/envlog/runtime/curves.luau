local function installCurves(Types, Instances, Trace)
    local Enum = Types.Enum
    local MAX_KEYS = 4096
    local scratch = buffer.create(4)
    local function scalar(value)
        if type(value) ~= "number" then error("number expected", 3) end
        if value ~= value or math.abs(value) == math.huge then error("finite number expected", 3) end
        buffer.writef32(scratch, 0, value)
        local result = buffer.readf32(scratch, 0)
        if math.abs(result) == math.huge then error("number out of range", 3) end
        return result
    end
    local function snapshot(key)
        if Types.valueType(key) ~= "FloatCurveKey" then error("FloatCurveKey expected", 3) end
        return table.freeze({ Time = scalar(key.Time), Value = scalar(key.Value),
            Interpolation = key.Interpolation, LeftTangent = key.LeftTangent,
            RightTangent = key.RightTangent })
    end
    local function copy(key)
        local out = Types.FloatCurveKey.new(key.Time, key.Value, key.Interpolation)
        if key.LeftTangent ~= nil then out.LeftTangent = key.LeftTangent end
        if key.RightTangent ~= nil then out.RightTangent = key.RightTangent end
        return out
    end
    local function keys(self)
        return rawget(self, "__floatCurveKeys") or {}
    end
    local function replace(self, values)
        rawset(self, "__floatCurveKeys", table.freeze(values))
        local props = rawget(self, "__props")
        local previous = props.Length
        props.Length = #values
        if previous ~= #values then Instances.propertyChanged(self, "Length", #values) end
    end
    local function index(value)
        if type(value) ~= "number" or value ~= value or math.abs(value) == math.huge then error("index expected", 3) end
        return math.floor(value)
    end
    local function checkSize(count)
        if count > MAX_KEYS then
            Trace.limit("curve-keys", MAX_KEYS, count, "FloatCurve key limit exceeded")
            error("FloatCurve key limit exceeded", 3)
        end
    end
    Instances.defineClass("FloatCurve", "Instance", { Length = 0 }, {
        SetKeys = function(self, input)
            if type(input) ~= "table" then error("array expected", 2) end
            local sorted, seen = {}, {}
            for _, key in ipairs(input) do
                checkSize(#sorted + 1)
                local value = snapshot(key)
                if not seen[value.Time] then
                    seen[value.Time] = true
                    sorted[#sorted + 1] = value
                end
            end
            table.sort(sorted, function(a, b) return a.Time < b.Time end)
            replace(self, sorted)
            return #sorted
        end,
        GetKeys = function(self)
            local out = {}
            for i, key in ipairs(keys(self)) do out[i] = copy(key) end
            return out
        end,
        GetKeyAtIndex = function(self, position)
            local key = keys(self)[index(position)]
            if not key then error("key index out of range", 2) end
            return copy(key)
        end,
        GetKeyIndicesAtTime = function(self, time)
            time = scalar(time)
            local values = keys(self)
            local before, after = math.min(1, #values), #values
            for i, key in ipairs(values) do
                if key.Time <= time then before = i end
                if key.Time >= time then after = i; break end
            end
            return { before, after }
        end,
        InsertKey = function(self, key)
            local value, values = snapshot(key), table.clone(keys(self))
            for i, existing in ipairs(values) do
                if value.Time == existing.Time then
                    values[i] = value
                    replace(self, values)
                    return { false, i }
                elseif value.Time < existing.Time then
                    checkSize(#values + 1)
                    table.insert(values, i, value)
                    replace(self, values)
                    return { true, i }
                end
            end
            checkSize(#values + 1)
            values[#values + 1] = value
            replace(self, values)
            return { true, #values }
        end,
        RemoveKeyAtIndex = function(self, startingIndex, count)
            startingIndex, count = index(startingIndex), index(count or 1)
            local values = keys(self)
            if startingIndex < 1 or startingIndex > #values or count < 0 then error("key index out of range", 2) end
            local remaining, removed = {}, 0
            for i, key in ipairs(values) do
                if i >= startingIndex and i - startingIndex < count then removed += 1
                else remaining[#remaining + 1] = key end
            end
            replace(self, remaining)
            return removed
        end,
        GetValueAtTime = function(self, time)
            time = scalar(time)
            local values = keys(self)
            if #values == 0 then return nil end
            if time <= values[1].Time then return values[1].Value end
            if time >= values[#values].Time then return values[#values].Value end
            for i = 1, #values - 1 do
                local first, last = values[i], values[i + 1]
                if time <= last.Time then
                    if time == last.Time then return last.Value end
                    if first.Interpolation == Enum.KeyInterpolationMode.Constant then return first.Value end
                    local duration = last.Time - first.Time
                    local alpha = (time - first.Time) / duration
                    if first.Interpolation == Enum.KeyInterpolationMode.Linear then
                        return scalar(first.Value + (last.Value - first.Value) * alpha)
                    end
                    local a2, a3 = alpha * alpha, alpha * alpha * alpha
                    return scalar((2 * a3 - 3 * a2 + 1) * first.Value
                        + (a3 - 2 * a2 + alpha) * duration * (first.RightTangent or 0)
                        + (-2 * a3 + 3 * a2) * last.Value
                        + (a3 - a2) * duration * (last.LeftTangent or 0))
                end
            end
        end,
    })
end

return installCurves
