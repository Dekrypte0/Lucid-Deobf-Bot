return function(Types, Instances, World, Config, measure, Trace)
    local V, E = Types.Vector2, Types.Enum
    local previous = Instances.computedProperty
    local function props(inst) return rawget(inst, "__props") end
    local function children(inst) return rawget(inst, "__children") end
    local function dim(value, parent) return value and parent * value.Scale + value.Offset or 0 end
    local function named(value, fallback) return value and value.Name or fallback end
    local function component(inst, class)
        for _, child in ipairs(children(inst)) do if Instances.isA(child, class) then return child end end
    end
    local function plainText(p)
        local text = p.Text or ""
        if p.RichText then
            text = text:gsub("<[bB][rR]%s*/?>", "\n"):gsub("<[^>]*>", "")
                :gsub("&lt;", "<"):gsub("&gt;", ">"):gsub("&quot;", '"'):gsub("&apos;", "'"):gsub("&amp;", "&")
        end
        return text
    end
    local function font(p)
        local family = p.FontFace and p.FontFace.Family or ""
        if family:find("Gotham", 1, true) then return E.Font.Gotham end
        if family:find("Roboto", 1, true) then return E.Font.Roboto end
        return p.Font or E.Font.SourceSans
    end
    local function textBounds(inst, size)
        local p, text = props(inst), plainText(props(inst))
        local bounds = V.new(p.TextWrapped and size.X or 0, 0)
        local pixels = p.TextSize or 14
        if p.TextScaled and size.X > 0 and size.Y > 0 then
            local constraint = component(inst, "UITextSizeConstraint")
            local low = constraint and props(constraint).MinTextSize or 1
            local high = math.min(100, constraint and props(constraint).MaxTextSize or 100)
            for _ = 1, 8 do
                if low > high then break end
                local mid = math.floor((low + high) / 2)
                local result = measure(text, mid, font(p), bounds)
                if result.X <= size.X and result.Y <= size.Y then pixels, low = mid, mid + 1 else high = mid - 1 end
            end
        end
        return measure(text, pixels, font(p), bounds), text
    end
    local function layoutContext()
        local cache, busy, layouts, budget = {}, {}, {}, 2048
        local geometry, arrange
        local viewport = Config.scene and Config.scene.viewport or { 1920, 1080 }
        local rootSize = V.new(viewport[1], viewport[2])
        local function baseSize(inst, parentSize, scale)
            local p, s = props(inst), props(inst).Size
            if not Types.isA(s, "UDim2") then return parentSize end
            local size = V.new(math.max(0, dim(s.X, parentSize.X) * scale), math.max(0, dim(s.Y, parentSize.Y) * scale))
            local constraint = component(inst, "UISizeConstraint")
            if constraint then
                local cp = props(constraint)
                size = V.new(math.clamp(size.X, cp.MinSize.X, cp.MaxSize.X), math.clamp(size.Y, cp.MinSize.Y, cp.MaxSize.Y))
            end
            local aspect = component(inst, "UIAspectRatioConstraint")
            if aspect and props(aspect).AspectRatio > 0 then
                local ratio = props(aspect).AspectRatio
                if named(props(aspect).DominantAxis) == "Height" then size = V.new(size.Y * ratio, size.Y)
                else size = V.new(size.X, size.X / ratio) end
            end
            return size
        end
        arrange = function(parent, parentGeometry)
            if layouts[parent] then return layouts[parent] end
            local out = { positions = {}, sizes = {}, content = V.zero }
            layouts[parent] = out
            local layout = component(parent, "UIListLayout") or component(parent, "UIGridLayout")
            if not layout then return out end
            local p, scale = props(layout), parentGeometry.scale
            local padding = component(parent, "UIPadding")
            local pp = padding and props(padding) or {}
            local left, top = dim(pp.PaddingLeft, parentGeometry.size.X), dim(pp.PaddingTop, parentGeometry.size.Y)
            local right, bottom = dim(pp.PaddingRight, parentGeometry.size.X), dim(pp.PaddingBottom, parentGeometry.size.Y)
            local available = V.new(math.max(0, parentGeometry.size.X - left - right), math.max(0, parentGeometry.size.Y - top - bottom))
            local items = {}
            for index, child in ipairs(children(parent)) do
                if Instances.isA(child, "GuiObject") and props(child).Visible ~= false then
                    items[#items + 1] = { inst = child, index = index }
                    if #items >= 1024 then break end
                end
            end
            table.sort(items, function(a, b)
                local ap, bp = props(a.inst), props(b.inst)
                local av = named(p.SortOrder) == "Name" and ap.Name or ap.LayoutOrder or 0
                local bv = named(p.SortOrder) == "Name" and bp.Name or bp.LayoutOrder or 0
                return av == bv and a.index < b.index or av < bv
            end)
            local horizontal = named(p.FillDirection) == "Horizontal"
            local cursor, cross = 0, 0
            if Instances.isA(layout, "UIGridLayout") then
                local cell, gap = p.CellSize or Types.UDim2.fromOffset(100, 100), p.CellPadding or Types.UDim2.fromOffset(5, 5)
                local w, h = math.max(0, dim(cell.X, available.X)), math.max(0, dim(cell.Y, available.Y))
                local gx, gy = math.max(0, dim(gap.X, available.X)), math.max(0, dim(gap.Y, available.Y))
                local count = math.max(1, math.floor(((horizontal and available.X or available.Y) + (horizontal and gx or gy))
                    / math.max(1, horizontal and w + gx or h + gy)))
                if p.FillDirectionMaxCells and p.FillDirectionMaxCells > 0 then count = math.min(count, p.FillDirectionMaxCells) end
                for index, entry in ipairs(items) do
                    local major, minor = (index - 1) % count, math.floor((index - 1) / count)
                    local x, y = horizontal and major or minor, horizontal and minor or major
                    out.positions[entry.inst], out.sizes[entry.inst] = V.new(left + x * (w + gx), top + y * (h + gy)), V.new(w, h)
                    out.content = V.new(math.max(out.content.X, x * (w + gx) + w), math.max(out.content.Y, y * (h + gy) + h))
                end
            else
                local gap = math.max(0, dim(p.Padding, horizontal and available.X or available.Y))
                for _, entry in ipairs(items) do
                    local size = baseSize(entry.inst, parentGeometry.size, scale)
                    out.sizes[entry.inst] = size
                    out.positions[entry.inst] = V.new(left + (horizontal and cursor or 0), top + (horizontal and 0 or cursor))
                    cursor += (horizontal and size.X or size.Y) + gap
                    cross = math.max(cross, horizontal and size.Y or size.X)
                end
                cursor = math.max(0, cursor - (#items > 0 and gap or 0))
                out.content = horizontal and V.new(cursor, cross) or V.new(cross, cursor)
            end
            local hx, vy = named(p.HorizontalAlignment), named(p.VerticalAlignment)
            local ox = hx == "Center" and (available.X - out.content.X) / 2 or hx == "Right" and available.X - out.content.X or 0
            local oy = vy == "Center" and (available.Y - out.content.Y) / 2 or vy == "Bottom" and available.Y - out.content.Y or 0
            for child, pos in pairs(out.positions) do out.positions[child] = pos + V.new(ox, oy) end
            return out
        end
        geometry = function(inst, depth)
            if cache[inst] then return cache[inst] end
            if not inst or depth > 32 or busy[inst] or budget <= 0 then return { size = rootSize, position = V.zero, scale = 1, rotation = 0 } end
            budget -= 1
            busy[inst] = true
            local p, parent = props(inst), rawget(inst, "__parent")
            local pg = geometry(parent, depth + 1)
            local scale = pg.scale
            local scaler = component(inst, "UIScale")
            if scaler then scale *= props(scaler).Scale end
            local size, position = baseSize(inst, pg.size, scale), pg.position
            if Instances.isA(inst, "ScreenGui") then
                local inset = p.IgnoreGuiInset and 0 or 36
                size, position = V.new(rootSize.X, math.max(0, rootSize.Y - inset)), V.new(0, inset)
            elseif Instances.isA(inst, "SurfaceGui") then size = p.CanvasSize or rootSize
            elseif Instances.isA(inst, "GuiObject") then
                local override = parent and arrange(parent, pg)
                if override and override.positions[inst] then
                    size, position = override.sizes[inst], pg.position + override.positions[inst]
                else
                    local pos, anchor = p.Position or Types.UDim2.new(), p.AnchorPoint or V.zero
                    position += V.new(dim(pos.X, pg.size.X) * scale - anchor.X * size.X, dim(pos.Y, pg.size.Y) * scale - anchor.Y * size.Y)
                end
                if parent and Instances.isA(parent, "ScrollingFrame") then position -= props(parent).CanvasPosition or V.zero end
            end
            local result = { size = size, position = position, scale = scale, rotation = pg.rotation + (p.Rotation or 0) }
            cache[inst], busy[inst] = result, nil
            return result
        end
        return geometry, arrange
    end
    Instances.computedProperty = function(inst, key)
        if key == "ContentText" and props(inst).Text ~= nil then return true, plainText(props(inst)) end
        if key == "AbsoluteSize" or key == "AbsolutePosition" or key == "AbsoluteRotation" or key == "TextBounds"
            or key == "AbsoluteContentSize" or key == "AbsoluteCanvasSize" or key == "AbsoluteWindowSize" then
            local geometry, arrange = layoutContext()
            if key == "AbsoluteContentSize" and (Instances.isA(inst, "UIListLayout") or Instances.isA(inst, "UIGridLayout")) then
                local parent = rawget(inst, "__parent")
                return true, parent and arrange(parent, geometry(parent, 0)).content or V.zero
            end
            if Instances.isA(inst, "GuiBase2d") then
                local g = geometry(inst, 0)
                if key == "AbsoluteSize" or key == "AbsoluteWindowSize" then return true, g.size end
                if key == "AbsolutePosition" then return true, g.position end
                if key == "AbsoluteRotation" then return true, g.rotation end
                if key == "TextBounds" and props(inst).Text ~= nil then return true, textBounds(inst, g.size) end
                if key == "AbsoluteCanvasSize" and Instances.isA(inst, "ScrollingFrame") then
                    local s = props(inst).CanvasSize
                    local size = V.new(dim(s.X, g.size.X), dim(s.Y, g.size.Y))
                    local content, auto = arrange(inst, g).content, named(props(inst).AutomaticCanvasSize)
                    return true, V.new((auto == "X" or auto == "XY") and math.max(size.X, content.X) or size.X,
                        (auto == "Y" or auto == "XY") and math.max(size.Y, content.Y) or size.Y)
                end
            end
        end
        return previous and previous(inst, key) or false
    end
    World.guiLayout = { textBounds = textBounds, approximation = "Offline font metrics; rich-text font spans and rendered glyph shaping are not established" }
end
