return function(Types, metrics, Trace)
    local aliases = { Legacy = "SourceSans" }
    local missing = {}
    local function finite(value)
        return type(value) == "number" and value == value and math.abs(value) < math.huge
    end
    return function(text, size, font, bounds)
        if type(text) ~= "string" then error("string expected for text", 3) end
        if not finite(size) or size < 0 or size > 1000000 then error("invalid font size", 3) end
        if Types.valueType(font) ~= "EnumItem" or font.EnumType ~= Types.Enum.Font then
            error("Enum.Font expected", 3)
        end
        if Types.valueType(bounds) ~= "Vector2" then error("Vector2 expected for frameSize", 3) end
        if not finite(bounds.X) or not finite(bounds.Y) or bounds.X < 0 or bounds.Y < 0 then
            error("invalid frameSize", 3)
        end
        if #text > 262144 then error("text exceeds the 262144-byte measurement limit", 3) end
        size = math.floor(size)
        if text == "" or size == 0 then return Types.Vector2.zero end
        local face = metrics[font.Name] or metrics[aliases[font.Name]]
        if not face then
            if not missing[font.Name] and Trace then
                missing[font.Name] = true
                Trace.note("TextService uses SourceSans metrics for unavailable font " .. font.Name)
            end
            face = metrics.SourceSans
        end
        local maximum = bounds.X > 0 and bounds.X or math.huge
        local scale = size / face.height
        local line, widest, lines, pending = 0, 0, 1, 0
        local word, wordWidth = {}, 0
        local function newLine()
            widest = math.max(widest, line)
            line, pending, lines = 0, 0, lines + 1
        end
        local function flushWord()
            if #word == 0 then return end
            if line > 0 and line + pending + wordWidth > maximum then newLine() end
            if line > 0 then line += pending end
            pending = 0
            for _, width in ipairs(word) do
                if line > 0 and line + width > maximum then newLine() end
                line += width
            end
            table.clear(word)
            wordWidth = 0
        end
        text = text:gsub("\r\n", "\n"):gsub("\r", "\n")
        for _, code in utf8.codes(text) do
            if code == 10 then
                flushWord()
                newLine()
            elseif code == 32 or code == 9 then
                flushWord()
                pending += (face.advances[32] or face.fallback) * scale * (code == 9 and 4 or 1)
            else
                local width = (face.advances[code] or face.fallback) * scale
                word[#word + 1] = width
                wordWidth += width
                if code == 45 or code == 0x200b then flushWord() end
            end
        end
        flushWord()
        widest = math.max(widest, line)
        return Types.Vector2.new(math.ceil(widest), lines * size)
    end
end
