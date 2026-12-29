













local function makePath2D(Types, Instances, Trace)
    local Vector2, Vector3, UDim2 = Types.Vector2, Types.Vector3, Types.UDim2
    local Enum, Rect = Types.Enum, Types.Rect

    local Path2D = {}

    
    local FB = buffer.create(4)
    local function f32(x)
        buffer.writef32(FB, 0, x)
        return buffer.readf32(FB, 0)
    end

    local function udim2Parts(u)
        if type(u) ~= "table" then return nil end
        local X, Y = u.X, u.Y
        if type(X) ~= "table" or type(Y) ~= "table" then return nil end
        return X.Scale or 0, X.Offset or 0, Y.Scale or 0, Y.Offset or 0
    end

    
    local Builder = {}
    Builder.__index = Builder

    local function v2(x, y) return Vector2.new(x, y) end

    local function pushPoint(self, x, y)
        local pts, cum = self.points, self.cum
        local prev = pts[#pts]
        local d = 0
        if prev then
            local dx, dy = x - prev.x, y - prev.y
            d = math.sqrt(dx * dx + dy * dy)
        end
        table.insert(pts, { x = x, y = y })
        table.insert(cum, self.total + d)
        self.total = self.total + d
    end

    local function newBuilder()
        return setmetatable({
            points = {},
            cum = {},
            total = 0,
            subpaths = {},
        }, Builder)
    end

    function Builder:MoveTo(x, y)
        x, y = tonumber(x) or 0, tonumber(y) or 0
        self.points, self.cum, self.total = {}, {}, 0
        table.insert(self.subpaths, { x = x, y = y })
        pushPoint(self, x, y)
        return self
    end

    function Builder:LineTo(x, y)
        x, y = tonumber(x) or 0, tonumber(y) or 0
        if #self.points == 0 then return self:MoveTo(x, y) end
        pushPoint(self, x, y)
        return self
    end

    function Builder:BezierTo(cpx1, cpy1, cpx2, cpy2, x, y)
        local p0 = self.points[#self.points]
        if not p0 then return self:MoveTo(x, y) end
        cpx1, cpy1 = tonumber(cpx1) or 0, tonumber(cpy1) or 0
        cpx2, cpy2 = tonumber(cpx2) or 0, tonumber(cpy2) or 0
        x, y = tonumber(x) or 0, tonumber(y) or 0
        local steps = 24
        for i = 1, steps do
            local t = i / steps
            local mt = 1 - t
            local a, b, c, d = mt * mt * mt, 3 * mt * mt * t, 3 * mt * t * t, t * t * t
            pushPoint(self,
                a * p0.x + b * cpx1 + c * cpx2 + d * x,
                a * p0.y + b * cpy1 + c * cpy2 + d * y)
        end
        return self
    end

    function Builder:ArcTo(cx, cy, x, y)
        local p0 = self.points[#self.points]
        if not p0 then return self:MoveTo(x, y) end
        cx, cy = tonumber(cx) or 0, tonumber(cy) or 0
        x, y = tonumber(x) or 0, tonumber(y) or 0

        local dx, dy = cx - p0.x, cy - p0.y
        local len = math.sqrt(dx * dx + dy * dy)
        if len < 1e-9 then return self:LineTo(x, y) end
        local tx, ty = dx / len, dy / len

        local ex, ey = x - p0.x, y - p0.y
        local eLen2 = ex * ex + ey * ey
        if eLen2 < 1e-12 then return self:LineTo(x, y) end

        local best
        for _, s in ipairs({ 1, -1 }) do
            local mx, my = -ty * s, tx * s
            local denom = 2 * (mx * ex + my * ey)
            if math.abs(denom) > 1e-12 then
                local r = -eLen2 / denom
                if r > 0 and not best then
                    best = { x = p0.x + r * mx, y = p0.y + r * my, r = r }
                end
            end
        end
        if not best then return self:LineTo(x, y) end

        local ox, oy, r = best.x, best.y, best.r
        local a0 = math.atan2(p0.y - oy, p0.x - ox)
        local a1 = math.atan2(y - oy, x - ox)
        local cross = (p0.x - ox) * ty - (p0.y - oy) * tx
        if cross > 0 then
            while a1 <= a0 do a1 = a1 + 2 * math.pi end
        else
            while a1 >= a0 do a1 = a1 - 2 * math.pi end
        end

        local steps = 32
        for i = 1, steps do
            local ang = a0 + (a1 - a0) * (i / steps)
            pushPoint(self, ox + math.cos(ang) * r, oy + math.sin(ang) * r)
        end
        return self
    end

    function Builder:Close()
        local start = self.subpaths[#self.subpaths]
        if not start then return self end
        if #self.points > 0 then pushPoint(self, start.x, start.y) end
        return self
    end

    local function pointAt(self, s)
        local pts, cum = self.points, self.cum
        if #pts == 0 then return nil end
        if s <= 0 then return v2(pts[1].x, pts[1].y) end
        if s >= self.total then
            local last = pts[#pts]
            return v2(last.x, last.y)
        end
        local lo, hi = 1, #cum
        while lo < hi do
            local mid = math.floor((lo + hi) / 2)
            if cum[mid] < s then lo = mid + 1 else hi = mid end
        end
        local i = math.max(lo, 2)
        local c0, c1 = cum[i - 1], cum[i]
        local t = (c1 - c0) > 1e-12 and (s - c0) / (c1 - c0) or 0
        local a, b = pts[i - 1], pts[i]
        return v2(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)
    end

    function Builder:GetPositionOnCurveArcLength(t)
        return pointAt(self, (tonumber(t) or 0) * self.total)
    end

    function Builder:GetTangentOnCurveArcLength(t)
        local s = (tonumber(t) or 0) * self.total
        local eps = math.max(self.total * 1e-4, 1e-6)
        local a = pointAt(self, math.max(0, s - eps))
        local b = pointAt(self, math.min(self.total, s + eps))
        local dx, dy = b.X - a.X, b.Y - a.Y
        local len = math.sqrt(dx * dx + dy * dy)
        if len < 1e-12 then return v2(0, 0) end
        return v2(dx / len, dy / len)
    end

    function Builder:GetClosestPointOnCurve(point)
        local px, py = point.X, point.Y
        local pts = self.points
        if #pts == 0 then return v2(0, 0) end
        if #pts == 1 then return v2(pts[1].x, pts[1].y) end
        local bestD, bestX, bestY = math.huge, 0, 0
        for i = 1, #pts - 1 do
            local a, b = pts[i], pts[i + 1]
            local abx, aby = b.x - a.x, b.y - a.y
            local l2 = abx * abx + aby * aby
            local t = 0
            if l2 > 1e-12 then
                t = ((px - a.x) * abx + (py - a.y) * aby) / l2
                if t < 0 then t = 0 elseif t > 1 then t = 1 end
            end
            local cx, cy = a.x + abx * t, a.y + aby * t
            local ddx, ddy = px - cx, py - cy
            local d2 = ddx * ddx + ddy * ddy
            if d2 < bestD then bestD, bestX, bestY = d2, cx, cy end
        end
        return v2(bestX, bestY)
    end

    function Builder:GetBoundingRect()
        local pts = self.points
        if #pts == 0 then
            return { X = 0, Y = 0, Width = 0, Height = 0, Min = v2(0, 0), Max = v2(0, 0) }
        end
        local minX, minY = pts[1].x, pts[1].y
        local maxX, maxY = pts[1].x, pts[1].y
        for i = 2, #pts do
            local p = pts[i]
            if p.x < minX then minX = p.x end
            if p.y < minY then minY = p.y end
            if p.x > maxX then maxX = p.x end
            if p.y > maxY then maxY = p.y end
        end
        return {
            X = minX, Y = minY,
            Width = maxX - minX, Height = maxY - minY,
            Min = v2(minX, minY), Max = v2(maxX, maxY),
        }
    end

    function Builder:GetLength() return self.total end

    
    
    local function coeffs(s)
        local n = #s // 2
        local x0, y0 = s[1], s[2]
        local c = { n = n, x0 = x0, y0 = y0 }
        if n == 2 then
            c.c1x, c.c1y = f32(s[3] - x0), f32(s[4] - y0)
        elseif n == 3 then
            local x1, y1, x2, y2 = s[3], s[4], s[5], s[6]
            c.c1x, c.c1y = f32(f32(x1 - x0) * 2), f32(f32(y1 - y0) * 2)
            c.c2x, c.c2y = f32(f32(x0 - f32(x1 * 2)) + x2), f32(f32(y0 - f32(y1 * 2)) + y2)
        else
            local x1, y1, x2, y2, x3, y3 = s[3], s[4], s[5], s[6], s[7], s[8]
            c.c1x, c.c1y = f32(f32(x1 - x0) * 3), f32(f32(y1 - y0) * 3)
            c.c2x = f32(f32(f32(x0 - f32(x1 * 2)) + x2) * 3)
            c.c2y = f32(f32(f32(y0 - f32(y1 * 2)) + y2) * 3)
            c.c3x = f32(f32(f32(x3 - x0) + f32(x1 * 3)) - f32(x2 * 3))
            c.c3y = f32(f32(f32(y3 - y0) + f32(y1 * 3)) - f32(y2 * 3))
        end
        return c
    end

    local function eval(c, u)
        if c.n == 2 then
            return f32(c.x0 + f32(c.c1x * u)), f32(c.y0 + f32(c.c1y * u))
        elseif c.n == 3 then
            return f32(c.x0 + f32(f32(c.c1x + f32(c.c2x * u)) * u)), f32(c.y0 + f32(f32(c.c1y + f32(c.c2y * u)) * u))
        end
        local ix, iy = f32(c.c2x + f32(c.c3x * u)), f32(c.c2y + f32(c.c3y * u))
        return f32(c.x0 + f32(f32(c.c1x + f32(ix * u)) * u)), f32(c.y0 + f32(f32(c.c1y + f32(iy * u)) * u))
    end

    local function tangentAt(c, u)
        if c.n == 2 then return c.c1x, c.c1y end
        if c.n == 3 then
            local k = f32(u * 2)
            return f32(c.c1x + f32(c.c2x * k)), f32(c.c1y + f32(c.c2y * k))
        end
        local k = f32(3 * u)
        return f32(c.c1x + f32(u * f32(f32(c.c2x * 2) + f32(c.c3x * k)))),
            f32(c.c1y + f32(u * f32(f32(c.c2y * 2) + f32(c.c3y * k))))
    end

    local function dist(ax, ay, bx, by)
        local dx, dy = f32(bx - ax), f32(by - ay)
        return f32(math.sqrt(f32(f32(dx * dx) + f32(dy * dy))))
    end

    
    
    local function eval0(c, u)
        if c.n == 2 then return f32(c.c1x * u), f32(c.c1y * u) end
        if c.n == 3 then
            return f32(f32(c.c1x + f32(c.c2x * u)) * u), f32(f32(c.c1y + f32(c.c2y * u)) * u)
        end
        local ix, iy = f32(c.c2x + f32(c.c3x * u)), f32(c.c2y + f32(c.c3y * u))
        return f32(f32(c.c1x + f32(ix * u)) * u), f32(f32(c.c1y + f32(iy * u)) * u)
    end
    local TOL = f32(1e-5)
    local function segLen(c)
        local function rec(t0, t1, x0, y0, x1, y1, depth)
            local tm = f32(f32(t0 + t1) * 0.5)
            local xm, ym = eval0(c, tm)
            local a = dist(x0, y0, x1, y1)
            local b = f32(dist(x0, y0, xm, ym) + dist(xm, ym, x1, y1))
            if depth >= 30 or f32(b - a) < TOL then return b end
            return f32(rec(t0, tm, x0, y0, xm, ym, depth + 1) + rec(tm, t1, xm, ym, x1, y1, depth + 1))
        end
        local x0, y0 = eval0(c, 0)
        local x1, y1 = eval0(c, 1)
        return rec(0, 1, x0, y0, x1, y1, 0)
    end

    
    local SIXTH = f32(1 / 6)
    local function arcU(c, s)
        local d2x, d2y = f32(c.c2x * 2), f32(c.c2y * 2)
        local d3x, d3y
        if c.n == 4 then d3x, d3y = f32(c.c3x * 3), f32(c.c3y * 3) end
        local function speed(u)
            local dx, dy
            if c.n == 3 then
                dx, dy = f32(c.c1x + f32(d2x * u)), f32(c.c1y + f32(d2y * u))
            else
                dx = f32(c.c1x + f32(u * f32(d2x + f32(u * d3x))))
                dy = f32(c.c1y + f32(u * f32(d2y + f32(u * d3y))))
            end
            return f32(math.sqrt(f32(f32(dx * dx) + f32(dy * dy))))
        end
        local h = f32(s / 32)
        local u = 0
        for _ = 1, 32 do
            local k1 = f32(h / speed(u))
            local k2 = f32(h / speed(f32(u + f32(k1 * 0.5))))
            local k3 = f32(h / speed(f32(u + f32(k2 * 0.5))))
            local k4 = f32(h / speed(f32(u + k3)))
            u = f32(u + f32(f32(f32(k1 + f32(2 * f32(k2 + k3))) + k4) * SIXTH))
        end
        return u
    end

    Path2D.f32 = f32
    Path2D.coeffs = coeffs
    Path2D.eval = eval
    Path2D.tangentAt = tangentAt
    Path2D.segLen = segLen
    Path2D.arcU = arcU
    Path2D.udim2Parts = udim2Parts
    Path2D.dist = dist

    
    
    local classic = {}
    classic.__index = classic

    function classic.new()
        return newBuilder()
    end

    function classic.GetControlPoints() return {} end
    function classic.GetMaxControlPoints() return 100 end

    Path2D.classic = classic
    Path2D.Builder = Builder
    Path2D.newBuilder = newBuilder

    
    
    
    
    local function parentSize(path)
        local parent = path.__parent
        if not parent then return nil end
        local size = parent.__props and parent.__props.Size
        local sx, ox, sy, oy = udim2Parts(size)
        if sx == nil then return nil end
        if sx ~= 0 or sy ~= 0 then return nil end
        return ox, oy
    end

    local function resolve(u, W, H)
        local sx, ox, sy, oy = udim2Parts(u)
        if not sx then return nil end
        return f32(f32(sx * W) + ox), f32(f32(sy * H) + oy)
    end

    
    local function segments(path)
        local W, H = parentSize(path)
        if not W then return nil end
        local points = path.__p2dPoints
        if not points then return {} end

        local pts = {}
        for i, cp in ipairs(points) do
            local props = cp.__props or {}
            local pos = { resolve(props.Position, W, H) }
            if pos[1] == nil then return nil end
            local left = { resolve(props.LeftTangent or props.RightTangent, W, H) }
            local right = { resolve(props.RightTangent or props.LeftTangent, W, H) }
            if left[1] == nil then left = { 0, 0 } end
            if right[1] == nil then right = { 0, 0 } end
            pts[i] = { pos[1], pos[2], left[1], left[2], right[1], right[2] }
        end

        local segs = {}
        for i = 1, #pts - 1 do
            local a, b = pts[i], pts[i + 1]
            local s = { a[1], a[2] }
            if a[5] ~= 0 or a[6] ~= 0 then
                table.insert(s, f32(a[1] + a[5]))
                table.insert(s, f32(a[2] + a[6]))
            end
            if b[3] ~= 0 or b[4] ~= 0 then
                table.insert(s, f32(b[1] + b[3]))
                table.insert(s, f32(b[2] + b[4]))
            end
            table.insert(s, b[1])
            table.insert(s, b[2])
            segs[i] = coeffs(s)
        end
        return segs
    end

    local function segsOf(path)
        if path.__p2dDirty or not path.__p2dSegs then
            path.__p2dSegs = segments(path)
            path.__p2dDirty = false
        end
        return path.__p2dSegs
    end

    local function totalLength(segs)
        local t = 0
        for _, c in ipairs(segs) do
            c.len = c.len or segLen(c)
            t = f32(t + c.len)
        end
        return t
    end

    
    local function locate(segs, t)
        t = f32(t)
        if t < 0 then t = 0 elseif t > 1 then t = 1 end
        local n = #segs
        if n == 0 then return nil end
        local x = f32(t * n)
        local k = math.min(math.floor(x), n - 1)
        return segs[k + 1], f32(x - k)
    end

    
    local function locateArc(segs, t)
        t = f32(t)
        if t < 0 then t = 0 elseif t > 1 then t = 1 end
        local L = totalLength(segs)
        local s = f32(t * L)
        for _, c in ipairs(segs) do
            if s <= c.len then
                if c.n == 2 then return c, f32(s / c.len) end
                return c, arcU(c, s)
            end
            s = f32(s - c.len)
        end
        return segs[1], 0
    end

    local function requireParent(path)
        local parent = path.__parent
        if not parent then
            error("Attempting to use Path2D with invalid parent", 0)
        end
        return parent
    end

    function Path2D.length(path)
        requireParent(path)
        local segs = segsOf(path)
        if not segs then return 0 end
        return totalLength(segs)
    end

    function Path2D.boundingRect(path)
        requireParent(path)
        local segs = segsOf(path)
        if not segs or #segs == 0 then
            return Rect.new(0, 0, 0, 0)
        end
        local minX, minY = math.huge, math.huge
        local maxX, maxY = -math.huge, -math.huge
        for _, c in ipairs(segs) do
            for i = 0, 16 do
                local x, y = eval(c, i / 16)
                if x < minX then minX = x end
                if y < minY then minY = y end
                if x > maxX then maxX = x end
                if y > maxY then maxY = y end
            end
        end
        return Rect.new(minX, minY, maxX, maxY)
    end

    function Path2D.positionOnCurve(path, t)
        requireParent(path)
        local segs = segsOf(path)
        if not segs or #segs == 0 then return UDim2.new() end
        local c, u = locate(segs, t)
        if not c then return UDim2.new() end
        local x, y = eval(c, u)
        local W, H = parentSize(path)
        return UDim2.fromScale(f32(x / W), f32(y / H))
    end

    function Path2D.tangentOnCurve(path, t)
        requireParent(path)
        local segs = segsOf(path)
        if not segs or #segs == 0 then return Vector2.new(0, 0) end
        local c, u = locate(segs, t)
        if not c then return Vector2.new(0, 0) end
        local x, y = tangentAt(c, u)
        return Vector2.new(x, y)
    end

    function Path2D.positionOnCurveArcLength(path, t)
        requireParent(path)
        local segs = segsOf(path)
        if not segs or #segs == 0 then return UDim2.new() end
        local c, u = locateArc(segs, t)
        if not c then return UDim2.new() end
        local x, y = eval(c, u)
        local W, H = parentSize(path)
        return UDim2.fromScale(f32(x / W), f32(y / H))
    end

    function Path2D.tangentOnCurveArcLength(path, t)
        requireParent(path)
        local segs = segsOf(path)
        if not segs or #segs == 0 then return Vector2.new(0, 0) end
        local c, u = locateArc(segs, t)
        if not c then return Vector2.new(0, 0) end
        local x, y = tangentAt(c, u)
        return Vector2.new(x, y)
    end

    Path2D.segments = segments
    Path2D.parentSize = parentSize

    
    
    
    
    local function numbersOf(path)
        local out = {}
        local points = path.__p2dPoints
        if not points then return out end
        for _, cp in ipairs(points) do
            local props = cp.__props or {}
            local sx, ox, sy, oy = udim2Parts(props.Position)
            if ox ~= nil then
                
                table.insert(out, ox)
                table.insert(out, oy)
            end
        end
        return out
    end

    local function bytesFrom(nums, stride, pick)
        local out, bad = {}, 0
        for i = 1, #nums, stride do
            local v = nums[i + (pick - 1)]
            if v and v >= 0 and v <= 255 and math.floor(v) == v then
                out[#out + 1] = string.char(v)
            else
                bad = bad + 1
                if bad > 4 then return nil, bad end
            end
        end
        if #out == 0 then return nil, bad end
        return table.concat(out), bad
    end

    local function nibblePairs(nums)
        local out, bad = {}, 0
        for i = 1, #nums, 2 do
            local hi, lo = nums[i], nums[i + 1]
            if hi and lo and hi >= 0 and hi <= 15 and lo >= 0 and lo <= 15 then
                out[#out + 1] = string.char(hi * 16 + lo)
            else
                bad = bad + 1
                if bad > 4 then return nil, bad end
            end
        end
        if #out == 0 then return nil, bad end
        return table.concat(out), bad
    end

    
    function Path2D.decodePayload(path)
        local nums = numbersOf(path)
        if #nums == 0 then return {} end

        local results = {}
        local function add(name, s, bad)
            if s and #s > 0 then
                table.insert(results, { name = name, text = s, bad = bad })
            end
        end

        local s1, b1 = bytesFrom(nums, 2, 1)
        local s2, b2 = bytesFrom(nums, 2, 2)
        local s3, b3 = bytesFrom(nums, 1, 1)
        local s4, b4 = nibblePairs(nums)
        add("x-byte", s1, b1)
        add("y-byte", s2, b2)
        add("seq-byte", s3, b3)
        add("nibble-pair", s4, b4)

        return results, nums
    end

    return Path2D
end

return makePath2D
