


return function(vectorNew, isReadonly)
    local floor = math.floor
    local band, bor, bxor, lsh, rsh = bit32.band, bit32.bor, bit32.bxor, bit32.lshift, bit32.rshift
    local MUL = { 0x7F2D, 0x4C95, 0xF42D, 0x5851 }
    local states, lib, methods = setmetatable({}, { __mode = "k" }), {}, {}
    local mt = { __type = "Random", __metatable = "The metatable is locked" }
    local function step(st)
        local a = { band(st.l, 65535), rsh(st.l, 16), band(st.h, 65535), rsh(st.h, 16) }
        local r0 = a[1] * MUL[1]
        local r1 = a[1] * MUL[2] + a[2] * MUL[1] + floor(r0 / 65536)
        local r2 = a[1] * MUL[3] + a[2] * MUL[2] + a[3] * MUL[1] + floor(r1 / 65536)
        local r3 = a[1] * MUL[4] + a[2] * MUL[3] + a[3] * MUL[2] + a[4] * MUL[1] + floor(r2 / 65536)
        local low = r0 % 65536 + (r1 % 65536) * 65536 + 105
        st.l = low % 4294967296
        st.h = (r2 % 65536 + (r3 % 65536) * 65536 + (low >= 4294967296 and 1 or 0)) % 4294967296
    end
    local function word(st)
        local h, l = st.h, st.l
        step(st)
        local xh = bxor(h, rsh(h, 18))
        local xl = bxor(l, bor(rsh(l, 18), lsh(h, 14)))
        return bit32.rrotate(bor(rsh(xl, 27), lsh(xh, 5)), rsh(h, 27))
    end
    local function number(n)
        if type(n) == "string" then n = tonumber(n) end
        if type(n) ~= "number" or n ~= n or math.abs(n) == math.huge then error("finite number expected", 3) end
        return n
    end
    local function state(self)
        local st = states[self]
        if not st then error("Random expected", 3) end
        return st
    end
    local function make(st)
        local value = newproxy(true)
        local proxyMT = getmetatable(value)
        for k, v in pairs(mt) do proxyMT[k] = v end
        states[value] = st
        return value
    end
    local serial = 0
    function lib.new(seed)
        if seed == nil then serial += 1; seed = os.time() + serial end
        seed = number(seed)
        
        local v = floor(seed)
        local m = math.abs(v)
        local hi, lo = floor(m / 4294967296) % 4294967296, m % 4294967296
        if v < 0 then
            lo = (4294967296 - lo) % 4294967296
            hi = (4294967295 - hi + (lo == 0 and 1 or 0)) % 4294967296
        end
        local st = { h = 0, l = 0 }
        step(st)
        local low = st.l + lo
        st.l = low % 4294967296
        st.h = (st.h + hi + (low >= 4294967296 and 1 or 0)) % 4294967296
        step(st)
        return make(st)
    end
    local function scale(w, range)
        local a = floor(w / 65536) * range
        local b = (w % 65536) * range
        return floor((a + floor(b / 65536)) / 65536)
    end
    function methods.NextNumber(self, ...)
        local st, n = state(self), select("#", ...)
        if n ~= 0 and n ~= 2 then error("Random:NextNumber requires 0 or 2 arguments", 2) end
        local a, b = ...
        if n == 2 then a, b = number(a), number(b) end
        local lo, hi = word(st), word(st)
        local u = hi * 2 ^ -32 + lo * 2 ^ -64
        if n == 0 then return u end
        if a > b then a, b = b, a end
        return a + (b - a) * u
    end
    function methods.NextInteger(self, a, b)
        local st = state(self)
        a, b = number(a), number(b)
        a, b = a < 0 and math.ceil(a) or floor(a), b < 0 and math.ceil(b) or floor(b)
        if a > b then a, b = b, a end
        if a < -9007199254740991 or b > 9007199254740991 then error("Random integer bounds exceed exact number range", 2) end
        local range = b - a + 1
        if range <= 4294967294 then return a + scale(word(st), range) end
        local lo, hi = word(st), word(st)
        local x = { lo % 65536, floor(lo / 65536), hi % 65536, floor(hi / 65536) }
        local y, remainder = {}, range
        for i = 1, 4 do y[i] = remainder % 65536; remainder = floor(remainder / 65536) end
        local limbs = table.create(8, 0)
        for i = 1, 4 do for j = 1, 4 do limbs[i + j - 1] += x[i] * y[j] end end
        for i = 1, 7 do limbs[i + 1] += floor(limbs[i] / 65536); limbs[i] %= 65536 end
        return a + ((limbs[8] * 65536 + limbs[7]) * 65536 + limbs[6]) * 65536 + limbs[5]
    end
    local fbuf = buffer.create(4)
    local function f32(x) buffer.writef32(fbuf, 0, x); return buffer.readf32(fbuf, 0) end
    function methods.NextUnitVector(self)
        local st = state(self)
        local lo, hi = word(st), word(st)
        local z = f32(f32(2 * f32(hi * 2 ^ -32)) - 1)
        local radius = f32(math.sqrt(f32(1 - f32(z * z))))
        local theta = f32(f32(2 * math.pi) * f32(lo * 2 ^ -32))
        return vectorNew(f32(radius * f32(math.cos(theta))), f32(radius * f32(math.sin(theta))), z)
    end
    function methods.Shuffle(self, t)
        local st = state(self)
        if type(t) ~= "table" then error("table expected", 2) end
        if table.isfrozen(t) or (isReadonly and isReadonly(t)) then error("attempt to modify a readonly table", 2) end
        local n = rawlen(t)
        for i = 1, n do if rawget(t, i) == nil then error("Random:Shuffle array has holes", 2) end end
        for i = n, 2, -1 do
            local j = 1 + scale(word(st), i)
            local a, b = rawget(t, i), rawget(t, j)
            rawset(t, i, b); rawset(t, j, a)
        end
    end
    function methods.Clone(self) local st = state(self); return make({ h = st.h, l = st.l }) end
    mt.__index = function(self, key)
        state(self)
        if methods[key] then return methods[key] end
        error(tostring(key) .. " is not a valid member of Random", 2)
    end
    mt.__newindex = function() error("Random is read only", 2) end
    mt.__eq = function(a, b)
        local x, y = states[a], states[b]
        return x ~= nil and y ~= nil and x.h == y.h and x.l == y.l
    end
    mt.__tostring = function() return "Random" end
    return lib, function(value) return states[value] ~= nil end, methods
end
