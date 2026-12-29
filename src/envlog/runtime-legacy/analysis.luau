





local function makeAnalysis()
    local Analysis = {}

    local KEYWORDS = {
        ["function"] = true, ["local"] = true, ["end"] = true, ["return"] = true,
        ["if"] = true, ["then"] = true, ["else"] = true, ["elseif"] = true,
        ["for"] = true, ["while"] = true, ["do"] = true, ["repeat"] = true,
        ["until"] = true, ["and"] = true, ["or"] = true, ["not"] = true,
        ["nil"] = true, ["true"] = true, ["false"] = true, ["require"] = true,
        ["self"] = true, ["in"] = true, ["break"] = true, ["goto"] = true,
    }

    
    function Analysis.entropy(s)
        if type(s) ~= "string" or #s == 0 then return 0 end
        local counts = {}
        local n = #s
        for i = 1, n do
            local b = s:byte(i)
            counts[b] = (counts[b] or 0) + 1
        end
        local h = 0
        for _, c in pairs(counts) do
            local p = c / n
            h = h - p * math.log(p, 2)
        end
        return h
    end

    
    function Analysis.keywordHits(s)
        if type(s) ~= "string" then return 0, "" end
        local seen = {}
        local n = 0
        for kw in s:gmatch("[%a_]+") do
            if KEYWORDS[kw] then
                if not seen[kw] then
                    seen[kw] = true
                    n = n + 1
                end
            end
        end
        local list = {}
        for kw in pairs(seen) do table.insert(list, kw) end
        table.sort(list)
        return n, table.concat(list, ", ")
    end

    
    function Analysis.classify(s, threshold)
        if type(s) ~= "string" or #s == 0 then return "empty", 0, 0 end
        local h = Analysis.entropy(s)
        local kw = Analysis.keywordHits(s)
        if kw >= 3 then return "lua source", h, kw end
        if h >= (threshold or 6.5) then return "high entropy blob", h, kw end
        return "text", h, kw
    end

    
    function Analysis.frequency(s, top)
        top = top or 8
        if type(s) ~= "string" or #s == 0 then return {} end
        local counts = {}
        for i = 1, #s do
            local b = s:byte(i)
            counts[b] = (counts[b] or 0) + 1
        end
        local list = {}
        for b, c in pairs(counts) do table.insert(list, { b = b, c = c }) end
        table.sort(list, function(a, b) return a.c > b.c end)
        local out = {}
        for i = 1, math.min(top, #list) do
            out[i] = {
                byte = list[i].b,
                char = (list[i].b >= 32 and list[i].b < 127) and string.char(list[i].b) or nil,
                count = list[i].c,
                share = list[i].c / #s,
            }
        end
        return out
    end

    
    function Analysis.preview(s, n)
        n = n or 160
        if type(s) ~= "string" then return "<nil>" end
        if #s <= n then return (s:gsub("[\r\n]", " ")) end
        return (s:sub(1, n):gsub("[\r\n]", " ")) .. ("  ...(%d more bytes)"):format(#s - n)
    end

    return Analysis
end

return makeAnalysis
