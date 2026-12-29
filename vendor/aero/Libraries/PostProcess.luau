--!nocheck
--[[
    aero LOGGER 1.2 — PostProcess
    Runs over the env-logger output after the sandbox finishes.

      Decoder ............ decodes escaped strings, folds string.char/rep/sub/reverse,
                           constant concatenation, table.concat, flags base64/hex blobs
      Devirtualizer ...... static env devirtualizer: getfenv()/getgenv()/_G["x"] -> x,
                           obj["Key"] -> obj.Key, A.M(A, ...) -> A:M(...),
                           constant-pool lookups P[12] -> literal, folded index math,
                           plus a static scan of the original input (VM / env refs)
      Reconstructor ...... not (a == b) -> a ~= b, `not not` in conditions,
                           `if not X then X = Y end` -> X = X or Y,
                           repeated / counting lines -> reconstructed for-loops,
                           nil-index failure analysis
      Renamer ............ scope-aware local renamer (PascalCase, hint based)
      SyntaxFixer ........ compiles the output and repairs unclosed / extra blocks
      Beautifier ......... token-based re-indent + spacing
      Commenter .......... explains each env-output line (uses the API dump)
      BehaviorTracer ..... classifies every event into a behaviour timeline

    Every stage is guarded: if a stage turns compiling output into broken output
    it is reverted, and a crashing stage is skipped.
]]
local Luau = require("@lune/luau")

local PostProcess = {}
PostProcess.Version = "1.2"

local sub, find, match, gsub, format, byte, char, rep, lower, upper =
    string.sub, string.find, string.match, string.gsub, string.format,
    string.byte, string.char, string.rep, string.lower, string.upper
local concat, insert, sort = table.concat, table.insert, table.sort

local function Set(list)
    local s = {}
    for _, v in ipairs(list) do s[v] = true end
    return s
end

local KEYWORDS = Set({
    "and", "break", "do", "else", "elseif", "end", "false", "for", "function",
    "if", "in", "local", "nil", "not", "or", "repeat", "return", "then", "true",
    "until", "while",
})

PostProcess.KnownGlobals = Set({
    "print", "warn", "error", "assert", "type", "typeof", "tostring", "tonumber",
    "pairs", "ipairs", "next", "select", "unpack", "rawget", "rawset", "rawequal",
    "rawlen", "setmetatable", "getmetatable", "pcall", "xpcall", "ypcall", "require",
    "loadstring", "load", "getfenv", "setfenv", "newproxy", "gcinfo", "collectgarbage",
    "tick", "time", "wait", "delay", "spawn", "elapsedTime", "string", "table", "math",
    "coroutine", "os", "debug", "utf8", "bit32", "buffer", "task", "game", "Game",
    "workspace", "Workspace", "script", "Enum", "Instance", "shared", "plugin",
    "settings", "UserSettings", "version", "Vector3", "Vector2", "CFrame", "Color3",
    "UDim", "UDim2", "BrickColor", "TweenInfo", "Ray", "Rect", "Region3", "NumberRange",
    "NumberSequence", "ColorSequence", "NumberSequenceKeypoint", "ColorSequenceKeypoint",
    "PhysicalProperties", "RaycastParams", "OverlapParams", "Random", "DateTime", "Font",
    "Faces", "Axes", "Vector3int16", "Vector2int16", "Region3int16", "PathWaypoint",
    "SharedTable", "vector", "CatalogSearchParams",
    -- executor environment
    "getgenv", "getrenv", "getreg", "getregistry", "getgc", "getsenv", "getrawmetatable",
    "setrawmetatable", "setreadonly", "isreadonly", "makereadonly", "hookfunction",
    "replaceclosure", "hookmetamethod", "newcclosure", "iscclosure", "islclosure",
    "checkcaller", "getnamecallmethod", "setnamecallmethod", "setclipboard",
    "toclipboard", "writefile", "readfile", "appendfile", "isfile", "isfolder",
    "makefolder", "delfile", "delfolder", "listfiles", "loadfile", "dofile", "request",
    "http_request", "syn", "http", "fluxus", "identifyexecutor", "getexecutorname",
    "Drawing", "WebSocket", "crypt", "base64", "cloneref", "gethui", "getconnections",
    "firesignal", "fireclickdetector", "firetouchinterest", "fireproximityprompt",
    "getupvalues", "getupvalue", "setupvalue", "getconstants", "getconstant",
    "setconstant", "getprotos", "getinfo", "getcallingscript", "getscriptclosure",
    "decompile", "mouse1click", "mouse1press", "mouse1release", "mouse2click",
    "mouse2press", "mouse2release", "mousemoverel", "mousemoveabs", "keypress",
    "keyrelease", "queue_on_teleport", "setfpscap", "getfpscap", "lz4compress",
    "lz4decompress", "rconsoleprint", "rconsoleclear", "setthreadidentity",
    "getthreadidentity", "isexecutorclosure", "clonefunction", "getscripts",
    "getloadedmodules", "getrunningscripts", "sethiddenproperty", "gethiddenproperty",
    "setscriptable", "getcustomasset", "messagebox", "isrbxactive", "cache",
})
local KnownGlobals = PostProcess.KnownGlobals

---------------------------------------------------------------------------
-- Lexer
---------------------------------------------------------------------------
local OPS3 = Set({ "...", "..=", "//=" })
local OPS2 = Set({ "==", "~=", "<=", ">=", "//", "..", "::", "->", "+=", "-=", "*=", "/=", "%=", "^=" })

local function CountNewlines(s)
    local _, n = gsub(s, "\n", "")
    return n
end

-- Token: { t = kind, v = text, gap = whitespace before, line = start line, nl = newlines in gap }
-- kinds: name kw num str lstr istr com lcom op eof
local function Lex(src)
    local toks, n = {}, 0
    local pos, len, line = 1, #src, 1
    while true do
        local start = find(src, "[^ \t\r\n\f\v]", pos)
        local gap = sub(src, pos, (start or len + 1) - 1)
        local nl = CountNewlines(gap)
        line += nl
        if not start then
            n += 1
            toks[n] = { t = "eof", v = "", gap = gap, line = line, nl = nl }
            break
        end
        pos = start
        local c = sub(src, pos, pos)
        local kind, stop
        if c == "-" and sub(src, pos + 1, pos + 1) == "-" then
            local eq = match(src, "^%-%-%[(=*)%[", pos)
            if eq then
                local _, close = find(src, "]" .. eq .. "]", pos, true)
                kind, stop = "lcom", close or len
            else
                local eol = find(src, "\n", pos, true)
                kind, stop = "com", (eol and eol - 1) or len
                if sub(src, stop, stop) == "\r" then stop -= 1 end
            end
        elseif c == "[" and match(src, "^%[=*%[", pos) then
            local eq = match(src, "^%[(=*)%[", pos)
            local _, close = find(src, "]" .. eq .. "]", pos, true)
            kind, stop = "lstr", close or len
        elseif c == '"' or c == "'" then
            local p = pos + 1
            local pattern = "[\\\n" .. c .. "]"
            stop = len
            while true do
                local f = find(src, pattern, p)
                if not f then break end
                local fc = sub(src, f, f)
                if fc == "\\" then
                    p = f + 2
                elseif fc == "\n" then
                    stop = f - 1
                    break
                else
                    stop = f
                    break
                end
            end
            kind = "str"
        elseif c == "`" then
            local p, depth = pos + 1, 0
            stop = len
            while true do
                local f = find(src, "[`\\{}\"']", p)
                if not f then break end
                local fc = sub(src, f, f)
                if fc == "\\" then
                    p = f + 2
                elseif depth == 0 then
                    if fc == "`" then stop = f break end
                    if fc == "{" then depth = 1 end
                    p = f + 1
                else
                    if fc == "{" then
                        depth += 1
                    elseif fc == "}" then
                        depth -= 1
                    elseif fc == '"' or fc == "'" then
                        local q = find(src, fc, f + 1, true)
                        p = (q or len) + 1
                        continue
                    end
                    p = f + 1
                end
            end
            kind = "istr"
        elseif find(c, "%d") or (c == "." and find(sub(src, pos + 1, pos + 1), "%d")) then
            local m = match(src, "^0[xXbB][%x_]*", pos)
                or match(src, "^[%d_]*%.?[%d_]*[eE][%+%-]?[%d_]+", pos)
                or match(src, "^[%d_]*%.?[%d_]*", pos)
            kind, stop = "num", pos + #m - 1
        elseif find(c, "[%a_]") then
            local m = match(src, "^[%a_][%w_]*", pos)
            stop = pos + #m - 1
            kind = KEYWORDS[m] and "kw" or "name"
        else
            local s3, s2 = sub(src, pos, pos + 2), sub(src, pos, pos + 1)
            if OPS3[s3] then
                stop = pos + 2
            elseif OPS2[s2] then
                stop = pos + 1
            else
                stop = pos
            end
            kind = "op"
        end
        local v = sub(src, pos, stop)
        n += 1
        toks[n] = { t = kind, v = v, gap = gap, line = line, nl = nl }
        line += CountNewlines(v)
        pos = stop + 1
    end
    return toks
end
PostProcess.Lex = Lex

local function Emit(toks)
    local out = table.create(#toks * 2)
    for i = 1, #toks do
        local t = toks[i]
        out[#out + 1] = t.gap
        out[#out + 1] = t.v
    end
    return concat(out)
end
PostProcess.Emit = Emit

-- indices of significant (non-comment, non-eof) tokens
local function Significant(toks)
    local s = {}
    for i = 1, #toks do
        local k = toks[i].t
        if k ~= "com" and k ~= "lcom" and k ~= "eof" then s[#s + 1] = i end
    end
    return s
end

-- remove raw tokens a..b (keeps the gap of a), replacing them by one token
local function Replace(toks, a, b, text, kind)
    toks[a].v = text
    toks[a].t = kind or toks[a].t
    for i = a + 1, b do
        toks[i].v = ""
        toks[i].gap = ""
        toks[i].t = "gone"
    end
end

local function HasCommentBetween(toks, a, b)
    for i = a, b do
        local k = toks[i].t
        if k == "com" or k == "lcom" then return true end
    end
    return false
end

local function IsValidIdent(s)
    return type(s) == "string" and match(s, "^[%a_][%w_]*$") ~= nil and not KEYWORDS[s]
end

---------------------------------------------------------------------------
-- Compile check
---------------------------------------------------------------------------
local function Check(text)
    local ok, err = pcall(Luau.compile, text)
    if ok then return true end
    local msg = tostring(err)
    local ln, why = match(msg, "syntax error: [^\n]-(%d+): ([^\n]*)")
    return false, tonumber(ln), why or msg
end
PostProcess.Check = Check

---------------------------------------------------------------------------
-- Strings
---------------------------------------------------------------------------
local ESC = { a = "\a", b = "\b", f = "\f", n = "\n", r = "\r", t = "\t", v = "\v",
    ["\\"] = "\\", ['"'] = '"', ["'"] = "'", ["\n"] = "\n" }

local function DecodeStringBody(body)
    local out, i, n = {}, 1, #body
    while i <= n do
        local c = sub(body, i, i)
        if c ~= "\\" then
            local j = find(body, "\\", i, true) or (n + 1)
            out[#out + 1] = sub(body, i, j - 1)
            i = j
        else
            local e = sub(body, i + 1, i + 1)
            if ESC[e] then
                out[#out + 1] = ESC[e]
                i += 2
            elseif e == "\r" then
                out[#out + 1] = "\n"
                i += (sub(body, i + 2, i + 2) == "\n") and 3 or 2
            elseif e == "x" then
                local h = match(body, "^%x%x", i + 2)
                if not h then return nil end
                out[#out + 1] = char(tonumber(h, 16))
                i += 4
            elseif e == "u" then
                local h = match(body, "^{(%x+)}", i + 2)
                if not h then return nil end
                local cp = tonumber(h, 16)
                if not cp or cp > 0x10FFFF then return nil end
                out[#out + 1] = utf8.char(cp)
                i += 4 + #h
            elseif e == "z" then
                local _, ws = find(body, "^[ \t\r\n\f\v]*", i + 2)
                i = ws + 1
            elseif find(e, "%d") then
                local d = match(body, "^%d%d?%d?", i + 1)
                local v = tonumber(d)
                if v > 255 then return nil end
                out[#out + 1] = char(v)
                i += 1 + #d
            else
                return nil
            end
        end
    end
    return concat(out)
end

local function StringValue(tok)
    if tok.t ~= "str" then return nil end
    local q = sub(tok.v, 1, 1)
    if #tok.v < 2 or sub(tok.v, -1) ~= q then return nil end
    return DecodeStringBody(sub(tok.v, 2, -2))
end
PostProcess.StringValue = StringValue

local function Quote(s)
    local valid = utf8.len(s) ~= nil
    local q = '"'
    if find(s, '"', 1, true) and not find(s, "'", 1, true) then q = "'" end
    local out = { q }
    local i, n = 1, #s
    while i <= n do
        local b = byte(s, i)
        local c = sub(s, i, i)
        if c == q or c == "\\" then
            out[#out + 1] = "\\" .. c
        elseif c == "\n" then
            out[#out + 1] = "\\n"
        elseif c == "\t" then
            out[#out + 1] = "\\t"
        elseif c == "\r" then
            out[#out + 1] = "\\r"
        elseif b >= 32 and b < 127 then
            out[#out + 1] = c
        elseif b >= 128 and valid then
            local w = (b >= 240 and 4) or (b >= 224 and 3) or (b >= 192 and 2) or 1
            out[#out + 1] = sub(s, i, i + w - 1)
            i += w - 1
        else
            out[#out + 1] = format("\\%03d", b)
        end
        i += 1
    end
    out[#out + 1] = q
    return concat(out)
end
PostProcess.Quote = Quote

local function Printable(s)
    if #s == 0 then return false end
    local good = 0
    for i = 1, #s do
        local b = byte(s, i)
        if (b >= 32 and b < 127) or b == 10 or b == 13 or b == 9 then good += 1 end
    end
    return good / #s >= 0.92
end

local B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
local B64Map = {}
for i = 1, 64 do B64Map[sub(B64, i, i)] = i - 1 end
local function Base64Decode(s)
    s = gsub(s, "=+$", "")
    local out, bits, nbits = {}, 0, 0
    for i = 1, #s do
        local v = B64Map[sub(s, i, i)]
        if v == nil then return nil end
        bits = bits * 64 + v
        nbits += 6
        if nbits >= 8 then
            nbits -= 8
            local by = bit32.rshift(bits, nbits) % 256
            out[#out + 1] = char(by)
            bits = bits % bit32.lshift(1, nbits)
        end
    end
    return concat(out)
end
PostProcess.Base64Decode = Base64Decode

local function BlobNote(s)
    if #s >= 16 and #s % 4 == 0 and match(s, "^[A-Za-z0-9+/]+=?=?$") and find(s, "[a-z]") and find(s, "[A-Z0-9]") then
        local d = Base64Decode(s)
        if d and #d >= 8 and Printable(d) then
            return "base64 -> " .. Quote(sub(d, 1, 80)) .. (#d > 80 and "..." or "")
        end
    end
    if #s >= 16 and #s % 2 == 0 and match(s, "^%x+$") then
        local d = gsub(s, "%x%x", function(h) return char(tonumber(h, 16)) end)
        if Printable(d) then
            return "hex -> " .. Quote(sub(d, 1, 80)) .. (#d > 80 and "..." or "")
        end
    end
    return nil
end

---------------------------------------------------------------------------
-- Pass: Decoder
---------------------------------------------------------------------------
local FOLDABLE = {
    char = function(args)
        local parts = {}
        for _, a in ipairs(args) do
            if type(a) ~= "number" or a % 1 ~= 0 or a < 0 or a > 255 then return nil end
            parts[#parts + 1] = char(a)
        end
        return concat(parts)
    end,
    rep = function(args)
        local s, n, sep = args[1], args[2], args[3]
        if type(s) ~= "string" or type(n) ~= "number" or n % 1 ~= 0 or n < 0 then return nil end
        if sep ~= nil and type(sep) ~= "string" then return nil end
        if (#s + #(sep or "")) * n > 4096 then return nil end
        return rep(s, n, sep)
    end,
    reverse = function(args)
        if #args ~= 1 or type(args[1]) ~= "string" then return nil end
        return string.reverse(args[1])
    end,
    upper = function(args)
        if #args ~= 1 or type(args[1]) ~= "string" then return nil end
        return upper(args[1])
    end,
    lower = function(args)
        if #args ~= 1 or type(args[1]) ~= "string" then return nil end
        return lower(args[1])
    end,
    sub = function(args)
        if type(args[1]) ~= "string" or type(args[2]) ~= "number" then return nil end
        if args[3] ~= nil and type(args[3]) ~= "number" then return nil end
        return sub(args[1], args[2], args[3])
    end,
}

local function LiteralValue(tok)
    if tok.t == "str" then return StringValue(tok), true end
    if tok.t == "num" then
        local v = tonumber((gsub(tok.v, "_", "")))
        return v, v ~= nil
    end
    return nil, false
end

-- parse `( lit, lit, ... )` starting at S[k] == "("; returns values, index of ")"
local function LiteralArgs(toks, S, k)
    if not S[k] or toks[S[k]].v ~= "(" then return nil end
    local args, j = {}, k + 1
    if toks[S[j]] and toks[S[j]].v == ")" then return args, j end
    while S[j] do
        local tok = toks[S[j]]
        local neg = false
        if tok.v == "-" and toks[S[j + 1]] and toks[S[j + 1]].t == "num" then
            neg = true
            j += 1
            tok = toks[S[j]]
        end
        local v, ok = LiteralValue(tok)
        if not ok or v == nil then return nil end
        args[#args + 1] = neg and -v or v
        local nxt = toks[S[j + 1]]
        if not nxt then return nil end
        if nxt.v == ")" then return args, j + 1 end
        if nxt.v ~= "," then return nil end
        j += 2
    end
    return nil
end

local function ShadowsName(toks, name)
    for i = 1, #toks - 1 do
        if toks[i].v == "local" and toks[i + 1] and toks[i + 1].v == name then return true end
    end
    return false
end

function PostProcess.Decode(text, ctx)
    local toks = Lex(text)
    local S = Significant(toks)
    local stats = ctx.Stats
    local stringShadowed = ShadowsName(toks, "string")
    -- 1) fold string library calls on literals
    if not stringShadowed then
        local k = 1
        while k <= #S do
            local a = toks[S[k]]
            -- string.fn(lits)
            if a.t == "name" and a.v == "string" and toks[S[k + 1]] and toks[S[k + 1]].v == "."
                and toks[S[k + 2]] and FOLDABLE[toks[S[k + 2]].v]
                and not (k > 1 and (toks[S[k - 1]].v == "." or toks[S[k - 1]].v == ":")) then
                local args, close = LiteralArgs(toks, S, k + 3)
                if args then
                    local ok, result = pcall(FOLDABLE[toks[S[k + 2]].v], args)
                    if ok and type(result) == "string" and not HasCommentBetween(toks, S[k], S[close]) then
                        Replace(toks, S[k], S[close], Quote(result), "str")
                        stats.decoded += 1
                        k = close
                    end
                end
            -- ("lit"):fn(lits)
            elseif a.v == "(" and toks[S[k + 1]] and toks[S[k + 1]].t == "str" and toks[S[k + 2]]
                and toks[S[k + 2]].v == ")" and toks[S[k + 3]] and toks[S[k + 3]].v == ":"
                and toks[S[k + 4]] and FOLDABLE[toks[S[k + 4]].v] and toks[S[k + 4]].v ~= "char" then
                local args, close = LiteralArgs(toks, S, k + 5)
                local base = StringValue(toks[S[k + 1]])
                if args and base then
                    insert(args, 1, base)
                    local ok, result = pcall(FOLDABLE[toks[S[k + 4]].v], args)
                    if ok and type(result) == "string" and not HasCommentBetween(toks, S[k], S[close]) then
                        Replace(toks, S[k], S[close], Quote(result), "str")
                        stats.decoded += 1
                        k = close
                    end
                end
            -- table.concat({ "a", "b" } [, "sep"])
            elseif a.t == "name" and a.v == "table" and toks[S[k + 1]] and toks[S[k + 1]].v == "."
                and toks[S[k + 2]] and toks[S[k + 2]].v == "concat" and toks[S[k + 3]]
                and toks[S[k + 3]].v == "(" and toks[S[k + 4]] and toks[S[k + 4]].v == "{" then
                local parts, j, okList = {}, k + 5, true
                while S[j] and toks[S[j]].v ~= "}" do
                    local v = StringValue(toks[S[j]])
                    if v == nil then okList = false break end
                    parts[#parts + 1] = v
                    local nx = toks[S[j + 1]]
                    if nx and (nx.v == "," or nx.v == ";") then j += 2 else j += 1 end
                end
                if okList and S[j] then
                    local sep, close = "", nil
                    local after = toks[S[j + 1]]
                    if after and after.v == ")" then
                        close = j + 1
                    elseif after and after.v == "," and toks[S[j + 2]] and toks[S[j + 2]].t == "str"
                        and toks[S[j + 3]] and toks[S[j + 3]].v == ")" then
                        sep = StringValue(toks[S[j + 2]])
                        close = sep and j + 3 or nil
                    end
                    if close and not HasCommentBetween(toks, S[k], S[close]) then
                        Replace(toks, S[k], S[close], Quote(concat(parts, sep)), "str")
                        stats.decoded += 1
                        k = close
                    end
                end
            end
            k += 1
        end
        text = Emit(toks)
        toks = Lex(text)
        S = Significant(toks)
    end
    -- 2) constant concatenation  "a" .. "b"
    local changed = true
    local rounds = 0
    while changed and rounds < 8 do
        changed = false
        rounds += 1
        for k = 1, #S - 2 do
            local a, op, b = toks[S[k]], toks[S[k + 1]], toks[S[k + 2]]
            if a.t == "str" and op.v == ".." and b.t == "str" then
                local prev = k > 1 and toks[S[k - 1]] or nil
                local nxt = toks[S[k + 3]]
                local prevOk = not prev or not (prev.v == "#" or prev.v == "-" or prev.v == "not"
                    or prev.v == "^" or prev.v == "." or prev.v == ":")
                local nextOk = not nxt or not (nxt.v == "^" or nxt.v == ":" or nxt.v == "."
                    or nxt.v == "[" or nxt.v == "(")
                local va, vb = StringValue(a), StringValue(b)
                if prevOk and nextOk and va and vb and #va + #vb < 4096
                    and not HasCommentBetween(toks, S[k], S[k + 2]) then
                    Replace(toks, S[k], S[k + 2], Quote(va .. vb), "str")
                    stats.decoded += 1
                    changed = true
                    break
                end
            end
        end
        if changed then
            text = Emit(toks)
            toks = Lex(text)
            S = Significant(toks)
        end
    end
    -- 3) rewrite escaped literals readably, collect blob notes
    for _, i in ipairs(S) do
        local tok = toks[i]
        if tok.t == "str" then
            local v = StringValue(tok)
            if v then
                if find(tok.v, "\\[%dxu]") then
                    local q = Quote(v)
                    if q ~= tok.v then
                        tok.v = q
                        stats.decoded += 1
                    end
                end
                local note = BlobNote(v)
                if note then ctx.LineNotes[#ctx.LineNotes + 1] = { key = sub(v, 1, 24), note = note } end
            end
        end
    end
    return Emit(toks)
end

---------------------------------------------------------------------------
-- Pass: static environment devirtualizer
---------------------------------------------------------------------------
local ENV_TABLE_CALLS = Set({ "getfenv", "getgenv", "getrenv" })
local ENV_TABLE_NAMES = Set({ "_G", "_ENV" })

local function FoldIndexMath(toks, S, ctx)
    -- [ num op num ... ] -> [ result ]
    local k = 1
    while k <= #S do
        if toks[S[k]].v == "[" and k > 1 then
            local prev = toks[S[k - 1]]
            if prev.t == "name" or prev.v == ")" or prev.v == "]" then
                local j, exprParts, onlyMath, hasOp = k + 1, {}, true, false
                while S[j] and toks[S[j]].v ~= "]" do
                    local t = toks[S[j]]
                    if t.t == "num" then
                        exprParts[#exprParts + 1] = gsub(t.v, "_", "")
                    elseif t.v == "+" or t.v == "-" or t.v == "*" or t.v == "/" or t.v == "%"
                        or t.v == "(" or t.v == ")" or t.v == "//" then
                        exprParts[#exprParts + 1] = t.v
                        hasOp = true
                    else
                        onlyMath = false
                        break
                    end
                    j += 1
                end
                if onlyMath and hasOp and S[j] and #exprParts >= 2 and #exprParts <= 40 then
                    local ok, fn = pcall(Luau.load, "return " .. concat(exprParts, " "), { debugName = "fold", environment = {} })
                    if ok and fn then
                        local ok2, v = pcall(fn)
                        if ok2 and type(v) == "number" and v == v and v % 1 == 0 and math.abs(v) < 2 ^ 31 then
                            Replace(toks, S[k + 1], S[j - 1], tostring(v), "num")
                            ctx.Stats.devirtualized += 1
                        end
                    end
                end
                k = j
            end
        end
        k += 1
    end
end

local function TokensEqual(toks, S, a1, a2, b1, b2)
    if a2 - a1 ~= b2 - b1 then return false end
    for i = 0, a2 - a1 do
        if toks[S[a1 + i]].v ~= toks[S[b1 + i]].v then return false end
    end
    return true
end

local function ConstantPools(toks, S, ctx)
    -- local P = { lit, lit, ... }  with only P[num] reads afterwards
    for k = 1, #S - 3 do
        if toks[S[k]].v == "local" and toks[S[k + 1]].t == "name" and toks[S[k + 2]].v == "="
            and toks[S[k + 3]].v == "{" then
            local name = toks[S[k + 1]].v
            local values, j, ok = {}, k + 4, true
            while S[j] and toks[S[j]].v ~= "}" do
                local t = toks[S[j]]
                local neg = false
                if t.v == "-" and toks[S[j + 1]] and toks[S[j + 1]].t == "num" then
                    neg = true
                    j += 1
                    t = toks[S[j]]
                end
                if t.t == "str" or t.t == "num" or t.v == "true" or t.v == "false" then
                    values[#values + 1] = (neg and "-" or "") .. t.v
                else
                    ok = false
                    break
                end
                local nx = toks[S[j + 1]]
                if nx and (nx.v == "," or nx.v == ";") then j += 2 else j += 1 end
            end
            local closeK = j
            if ok and S[closeK] and #values >= 3 then
                -- every other use must be name[num] read
                local uses, safe = {}, true
                for m = 1, #S do
                    local t = toks[S[m]]
                    if t.t == "name" and t.v == name and m ~= k + 1 then
                        local before = m > 1 and toks[S[m - 1]].v or ""
                        if before == "." or before == ":" then continue end
                        if before == "local" or before == "function" then safe = false break end
                        local lb, num, rb, after = toks[S[m + 1]], toks[S[m + 2]], toks[S[m + 3]], toks[S[m + 4]]
                        if lb and lb.v == "[" and num and num.t == "num" and rb and rb.v == "]"
                            and not (after and (after.v == "=" or after.v == "+=" or after.v == "-="
                                or after.v == "..=")) then
                            uses[#uses + 1] = m
                        else
                            safe = false
                            break
                        end
                    end
                end
                if safe and #uses > 0 then
                    for _, m in ipairs(uses) do
                        local idx = tonumber((gsub(toks[S[m + 2]].v, "_", "")))
                        local lit = idx and values[idx]
                        if lit then
                            Replace(toks, S[m], S[m + 3], lit, sub(lit, 1, 1) == '"' and "str" or "num")
                            ctx.Stats.devirtualized += 1
                        end
                    end
                    ctx.Pools[#ctx.Pools + 1] = { name = name, size = #values, resolved = #uses }
                end
            end
        end
    end
end

function PostProcess.Devirtualize(text, ctx)
    local toks = Lex(text)
    local S = Significant(toks)
    FoldIndexMath(toks, S, ctx)
    text = Emit(toks)
    toks = Lex(text)
    S = Significant(toks)
    ConstantPools(toks, S, ctx)
    text = Emit(toks)
    toks = Lex(text)
    S = Significant(toks)
    -- env aliases:  local Env = getfenv()  (never reassigned)
    local aliases = {}
    for m = 1, #S - 3 do
        if toks[S[m]].v == "local" and toks[S[m + 1]].t == "name" and toks[S[m + 2]].v == "=" then
            local f = toks[S[m + 3]]
            local isEnv = (ENV_TABLE_NAMES[f.v] and not (toks[S[m + 4]] and (toks[S[m + 4]].v == "." or toks[S[m + 4]].v == "[")))
                or (ENV_TABLE_CALLS[f.v] and toks[S[m + 4]] and toks[S[m + 4]].v == "(" and toks[S[m + 5]] and toks[S[m + 5]].v == ")")
            if isEnv then aliases[toks[S[m + 1]].v] = m + 1 end
        end
    end
    for name, declK in pairs(aliases) do
        for m = 1, #S do
            local t = toks[S[m]]
            if m ~= declK and t.t == "name" and t.v == name then
                local before = toks[S[m - 1]]
                local after = toks[S[m + 1]]
                if before and (before.v == "local" or before.v == "function" or before.v == "for" or before.v == ",") then aliases[name] = nil break end
                if after and (after.v == "=" or (after.v == "," and before and before.v == "local")) then aliases[name] = nil break end
            end
        end
    end
    local k = 1
    while k <= #S do
        local t = toks[S[k]]
        local prev = k > 1 and toks[S[k - 1]] or nil
        local prevIsField = prev and (prev.v == "." or prev.v == ":")
        -- getfenv()[ "x" ] / getfenv(0).x / _G["x"] / _G.x / Env.x -> x
        if t.t == "name" and not prevIsField and (ENV_TABLE_CALLS[t.v] or ENV_TABLE_NAMES[t.v] or aliases[t.v]) then
            local j = k + 1
            if ENV_TABLE_CALLS[t.v] then
                if toks[S[j]] and toks[S[j]].v == "(" then
                    if toks[S[j + 1]] and toks[S[j + 1]].v == ")" then
                        j += 2
                    elseif toks[S[j + 1]] and toks[S[j + 1]].t == "num" and toks[S[j + 2]] and toks[S[j + 2]].v == ")" then
                        j += 3
                    else
                        j = nil
                    end
                else
                    j = nil
                end
            end
            if j and S[j] then
                local key, last
                if toks[S[j]].v == "." and toks[S[j + 1]] and toks[S[j + 1]].t == "name" then
                    key, last = toks[S[j + 1]].v, j + 1
                elseif toks[S[j]].v == "[" and toks[S[j + 1]] and toks[S[j + 1]].t == "str"
                    and toks[S[j + 2]] and toks[S[j + 2]].v == "]" then
                    key, last = StringValue(toks[S[j + 1]]), j + 2
                end
                local after = last and toks[S[last + 1]]
                local isAssign = after and (after.v == "=" or after.v == "+=" or after.v == "..=")
                if key and KnownGlobals[key] and not isAssign and not HasCommentBetween(toks, S[k], S[last]) then
                    Replace(toks, S[k], S[last], key, "name")
                    ctx.Stats.devirtualized += 1
                    ctx.EnvResolved[key] = (ctx.EnvResolved[key] or 0) + 1
                    k = last
                end
            end
        -- { ["key"] = v } -> { key = v }
        elseif t.v == "[" and prev and (prev.v == "{" or prev.v == "," or prev.v == ";")
            and toks[S[k + 1]] and toks[S[k + 1]].t == "str" and toks[S[k + 2]] and toks[S[k + 2]].v == "]"
            and toks[S[k + 3]] and toks[S[k + 3]].v == "=" then
            local key = StringValue(toks[S[k + 1]])
            if IsValidIdent(key) and not HasCommentBetween(toks, S[k], S[k + 2]) then
                toks[S[k + 1]].v = key
                toks[S[k + 1]].t = "name"
                toks[S[k + 1]].gap = toks[S[k]].gap
                toks[S[k]].v = ""
                toks[S[k]].gap = ""
                toks[S[k]].t = "gone"
                toks[S[k + 2]].v = ""
                toks[S[k + 2]].gap = ""
                toks[S[k + 2]].t = "gone"
                ctx.Stats.devirtualized += 1
                k += 2
            end
        -- obj["Key"] -> obj.Key
        elseif t.v == "[" and prev and (prev.t == "name" or prev.v == ")" or prev.v == "]")
            and toks[S[k + 1]] and toks[S[k + 1]].t == "str" and toks[S[k + 2]] and toks[S[k + 2]].v == "]" then
            local key = StringValue(toks[S[k + 1]])
            if IsValidIdent(key) and not HasCommentBetween(toks, S[k], S[k + 2]) then
                toks[S[k]].v = "."
                toks[S[k]].t = "op"
                toks[S[k + 1]].v = key
                toks[S[k + 1]].t = "name"
                toks[S[k + 1]].gap = ""
                toks[S[k + 2]].v = ""
                toks[S[k + 2]].gap = ""
                toks[S[k + 2]].t = "gone"
                ctx.Stats.devirtualized += 1
                k += 2
            end
        end
        k += 1
    end
    text = Emit(toks)
    -- A.M(A, ...) -> A:M(...)
    toks = Lex(text)
    S = Significant(toks)
    k = 1
    while k <= #S do
        local t = toks[S[k]]
        local prev = k > 1 and toks[S[k - 1]] or nil
        if t.t == "name" and not (prev and (prev.v == "." or prev.v == ":")) then
            -- path: name (. name)*
            local e = k
            while toks[S[e + 1]] and toks[S[e + 1]].v == "." and toks[S[e + 2]] and toks[S[e + 2]].t == "name" do
                e += 2
            end
            -- need at least  base . Method (
            if e > k and toks[S[e + 1]] and toks[S[e + 1]].v == "(" then
                local objEnd = e - 2
                local argStart = e + 2
                local argEnd = argStart + (objEnd - k)
                if S[argEnd + 1] and TokensEqual(toks, S, k, objEnd, argStart, argEnd) then
                    local sep = toks[S[argEnd + 1]]
                    if (sep.v == "," or sep.v == ")") and not HasCommentBetween(toks, S[k], S[argEnd + 1]) then
                        toks[S[e - 1]].v = ":"
                        for m = argStart, argEnd do
                            toks[S[m]].v = ""
                            toks[S[m]].gap = ""
                            toks[S[m]].t = "gone"
                        end
                        if sep.v == "," then
                            sep.v = ""
                            sep.t = "gone"
                            if toks[S[argEnd + 2]] then toks[S[argEnd + 2]].gap = "" end
                        end
                        ctx.Stats.devirtualized += 1
                        k = argEnd + 1
                    end
                end
            end
        end
        k += 1
    end
    return Emit(toks)
end

-- Static scan of the original (obfuscated) input: VM fingerprint, constant pools,
-- environment names referenced through strings, URLs.
local VM_SIGNATURES = {
    { "Luraph", { "Luraph", "LPH_", "lura.ph" } },
    { "MoonSec", { "MoonSec", "moonsec", "MoonSecV3" } },
    { "IronBrew", { "IronBrew", "ironbrew", "IB2" } },
    { "Prometheus", { "Prometheus" } },
    { "WeAreDevs", { "wearedevs.net/obfuscator" } },
    { "Luarmor", { "luarmor", "Luarmor" } },
    { "Junkie", { "Junkie" } },
    { "PSU", { "PSU|", "Pandoras" } },
    { "Jayfuscator", { "Jayfuscator" } },
}
function PostProcess.StaticScan(source, api)
    local report = { vm = nil, strings = 0, envRefs = {}, urls = {}, pools = 0, bytes = #(source or "") }
    if type(source) ~= "string" or source == "" then return report end
    for _, sig in ipairs(VM_SIGNATURES) do
        for _, needle in ipairs(sig[2]) do
            if find(source, needle, 1, true) then report.vm = sig[1] break end
        end
        if report.vm then break end
    end
    if not report.vm and find(source, "return%s*%(?function%(") and #source > 20000 then
        report.vm = "generic VM (closure-wrapped bytecode)"
    end
    if #source > 4 * 1024 * 1024 then return report end
    local ok, toks = pcall(Lex, source)
    if not ok then return report end
    local seen, seenUrl = {}, {}
    local function Ref(name)
        if not seen[name] then
            seen[name] = true
            report.envRefs[#report.envRefs + 1] = name
        end
    end
    local prevBrace = false
    for i, tok in ipairs(toks) do
        if tok.t == "str" then
            local v = StringValue(tok)
            if v then
                report.strings += 1
                if KnownGlobals[v] then
                    Ref(v)
                elseif api and IsValidIdent(v) and #v > 3 and (api.IsService(v) or (api.ClassExists(v) and match(v, "Service$"))) then
                    Ref(v)
                end
                for url in string.gmatch(v, "https?://[%w%-%._~:/%?#%[%]@!%$&'%(%)%*%+,;=%%]+") do
                    if not seenUrl[url] then
                        seenUrl[url] = true
                        report.urls[#report.urls + 1] = url
                    end
                end
            end
        elseif tok.t == "name" and KnownGlobals[tok.v] and not (toks[i - 1] and (toks[i - 1].v == "." or toks[i - 1].v == ":")) then
            Ref(tok.v)
        end
        if tok.v == "{" then
            prevBrace = true
        elseif prevBrace then
            prevBrace = false
            if tok.t == "str" then
                local run, j = 0, i
                while toks[j] and (toks[j].t == "str" or toks[j].v == ",") and run < 2000 do
                    if toks[j].t == "str" then run += 1 end
                    j += 1
                end
                if run >= 8 then report.pools += 1 end
            end
        end
    end
    sort(report.envRefs)
    return report
end

---------------------------------------------------------------------------
-- Pass: Reconstructor
---------------------------------------------------------------------------
local COND_PREV = Set({ "if", "elseif", "while", "until", "and", "or", "(", ",", "=", "return", "{", "[" })
local COND_NEXT = Set({ "then", "do", "and", "or", ")", ",", ";", "end", "]", "}", "else", "elseif" })

local function SplitLines(text)
    local lines = {}
    for l in string.gmatch(text .. "\n", "(.-)\r?\n") do lines[#lines + 1] = l end
    if lines[#lines] == "" then lines[#lines] = nil end
    return lines
end
PostProcess.SplitLines = SplitLines

local function ReconstructLoops(text, ctx)
    local lines = SplitLines(text)
    -- don't touch text that has long strings/comments spanning lines
    local out, i = {}, 1
    local function Complete(l)
        local stripped = match(l, "^%s*(.-)%s*$")
        if stripped == "" or find(stripped, "^%-%-") then return false end
        local first = match(stripped, "^([%a_]+)")
        if first == "local" or first == "return" or first == "break" or first == "continue"
            or first == "end" or first == "else" or first == "elseif" or first == "until" then
            return false
        end
        if find(stripped, "%[=*%[") then return false end
        return (Check(stripped))
    end
    local lexCache = {}
    local function LineToks(l)
        local c = lexCache[l]
        if c then return c end
        local tk = Lex(l)
        lexCache[l] = tk
        return tk
    end
    while i <= #lines do
        local l = lines[i]
        local j = i
        -- identical run
        while lines[j + 1] == l do j += 1 end
        local count = j - i + 1
        if count >= 3 and Complete(l) then
            local indent = match(l, "^(%s*)")
            out[#out + 1] = indent .. format("for _ = 1, %d do -- [aero] reconstructed loop: %d identical iterations", count, count)
            out[#out + 1] = "    " .. l
            out[#out + 1] = indent .. "end"
            ctx.Stats.reconstructed += 1
            i = j + 1
            continue
        end
        -- counting run: lines equal except integer literals advancing by a constant step
        local base = (#l < 300 and Complete(l)) and LineToks(l) or nil
        if base then
            local nums = {}
            for p, tk in ipairs(base) do
                if tk.t == "num" and match(tk.v, "^%-?%d+$") then nums[#nums + 1] = p end
            end
            if #nums > 0 then
                local steps, last = nil, i
                local k = i + 1
                while k <= #lines and #lines[k] < 300 do
                    local tk = LineToks(lines[k])
                    if #tk ~= #base then break end
                    local okLine, varying = true, {}
                    for p = 1, #tk do
                        if tk[p].v ~= base[p].v or tk[p].gap ~= base[p].gap then
                            if tk[p].t ~= "num" or base[p].t ~= "num" or not match(tk[p].v, "^%d+$") then
                                okLine = false
                                break
                            end
                            varying[p] = true
                        end
                    end
                    if not okLine then break end
                    local n = k - i
                    local thisSteps = {}
                    for _, p in ipairs(nums) do
                        local d = tonumber(tk[p].v) - tonumber(base[p].v)
                        if d % n ~= 0 then okLine = false break end
                        thisSteps[p] = d // n
                    end
                    if not okLine then break end
                    if steps == nil then
                        steps = thisSteps
                        local any = false
                        for _, d in pairs(steps) do if d ~= 0 then any = true end end
                        if not any then break end
                    else
                        for p, d in pairs(thisSteps) do
                            if steps[p] ~= d then okLine = false break end
                        end
                        if not okLine then break end
                    end
                    last = k
                    k += 1
                end
                local count2 = last - i + 1
                if steps and count2 >= 3 then
                    local var = "Index"
                    for _, tk in ipairs(base) do if tk.v == var then var = "LoopIndex" end end
                    local indent = match(l, "^(%s*)")
                    local parts = {}
                    for p, tk in ipairs(base) do
                        local v = tk.v
                        local d = steps[p]
                        if d and d ~= 0 then
                            local start = tonumber(tk.v)
                            if d == 1 then
                                local off = start - 1
                                v = off == 0 and var or format("(%s + %d)", var, off)
                            else
                                v = format("(%d + (%s - 1) * %d)", start, var, d)
                            end
                        end
                        parts[#parts + 1] = (p == 1 and "" or tk.gap) .. v
                    end
                    local body = match(concat(parts), "^%s*(.-)%s*$")
                    out[#out + 1] = indent .. format("for %s = 1, %d do -- [aero] reconstructed loop: %d counted iterations", var, count2, count2)
                    out[#out + 1] = indent .. "    " .. body
                    out[#out + 1] = indent .. "end"
                    ctx.Stats.reconstructed += 1
                    i = last + 1
                    continue
                end
            end
        end
        out[#out + 1] = l
        i += 1
    end
    return concat(out, "\n")
end

function PostProcess.Reconstruct(text, ctx)
    local toks = Lex(text)
    local S = Significant(toks)
    local k = 1
    while k <= #S do
        local t = toks[S[k]]
        local prev = k > 1 and toks[S[k - 1]] or nil
        -- not (a == b) -> a ~= b
        if t.v == "not" and toks[S[k + 1]] and toks[S[k + 1]].v == "(" and (not prev or COND_PREV[prev.v]) then
            local depth, j, cmp, bad = 0, k + 1, nil, false
            while S[j] do
                local v = toks[S[j]].v
                if v == "(" or v == "[" or v == "{" then
                    depth += 1
                elseif v == ")" or v == "]" or v == "}" then
                    depth -= 1
                    if depth == 0 then break end
                elseif depth == 1 then
                    if v == "==" or v == "~=" then
                        if cmp then bad = true end
                        cmp = j
                    elseif v == "and" or v == "or" or v == "not" or v == ".." or v == "<" or v == ">"
                        or v == "<=" or v == ">=" or v == "function" then
                        bad = true
                    end
                end
                j += 1
            end
            local nxt = toks[S[j + 1]]
            if cmp and not bad and S[j] and (not nxt or COND_NEXT[nxt.v] or nxt.nl > 0)
                and not HasCommentBetween(toks, S[k], S[j]) then
                toks[S[cmp]].v = toks[S[cmp]].v == "==" and "~=" or "=="
                toks[S[k]].v = ""
                toks[S[k + 1]].v = ""
                toks[S[k + 1]].gap = ""
                toks[S[j]].v = ""
                toks[S[j]].gap = ""
                ctx.Stats.reconstructed += 1
                k = j
            end
        -- if not not X then  ->  if X then
        elseif t.v == "not" and toks[S[k + 1]] and toks[S[k + 1]].v == "not" and prev
            and (prev.v == "if" or prev.v == "elseif" or prev.v == "while" or prev.v == "until") then
            -- primary expression: name (.name | :name(...) | (...) | [...])*
            local j = k + 2
            if toks[S[j]] and toks[S[j]].t == "name" then
                j += 1
                while S[j] do
                    local v = toks[S[j]].v
                    if v == "." and toks[S[j + 1]] and toks[S[j + 1]].t == "name" then
                        j += 2
                    elseif v == "(" or v == "[" then
                        local depth = 0
                        repeat
                            local vv = toks[S[j]].v
                            if vv == "(" or vv == "[" or vv == "{" then depth += 1 end
                            if vv == ")" or vv == "]" or vv == "}" then depth -= 1 end
                            j += 1
                        until depth == 0 or not S[j]
                    elseif v == ":" and toks[S[j + 1]] and toks[S[j + 1]].t == "name" then
                        j += 2
                    else
                        break
                    end
                end
                local after = toks[S[j]]
                if after and (after.v == "then" or after.v == "do" or after.v == "and" or after.v == "or") then
                    toks[S[k]].v = ""
                    toks[S[k + 1]].v = ""
                    toks[S[k + 1]].gap = ""
                    toks[S[k + 2]].gap = " "
                    ctx.Stats.reconstructed += 1
                end
            end
        end
        k += 1
    end
    text = Emit(toks)
    -- single-line default:  if not X then X = Y end  ->  X = X or Y
    local lines = SplitLines(text)
    for i, l in ipairs(lines) do
        local indent, x, x2, y = match(l, "^(%s*)if not ([%a_][%w_%.]*) then ([%a_][%w_%.]*) = (.-) end%s*;?%s*$")
        if x and x == x2 and not find(y, "%-%-") and Check(y and ("local _ = " .. y) or "") then
            lines[i] = format("%s%s = %s or %s -- [aero] reconstructed default", indent, x, x, y)
            ctx.Stats.reconstructed += 1
        end
        -- nil guard visibility
        local ind2, g = match(l, "^(%s*)if ([%a_][%w_%.]*) == nil then end%s*$")
        if g then
            lines[i] = format("%sif %s == nil then end -- [aero] nil guard: %s was checked against nil", ind2, g, g)
        end
    end
    text = concat(lines, "\n")
    text = ReconstructLoops(text, ctx)
    -- nil-index failure analysis
    for key in string.gmatch(text, "attempt to index nil with '([^']+)'") do
        ctx.NilFailures[#ctx.NilFailures + 1] = key
    end
    return text
end

---------------------------------------------------------------------------
-- Pass: Renamer (scope aware)
---------------------------------------------------------------------------
local V1_PREFIXES = Set({
    "ComputedState", "RuntimeData", "LocalObject", "ProcessNode", "ActiveValue",
    "SystemCache", "EntityRef", "TempContext", "DynamicVar", "StoredItem", "ModuleAsset",
    "YieldData", "PointerRef", "IndexHolder", "BufferState",
})
local COMMON_SHORT = Set({ "i", "j", "k", "v", "_", "x", "y", "z", "n", "self", "ok", "dt" })
local DATATYPES = Set({ "Vector3", "Vector2", "CFrame", "Color3", "UDim2", "UDim", "BrickColor",
    "TweenInfo", "Ray", "NumberRange", "NumberSequence", "ColorSequence", "Rect", "Region3",
    "RaycastParams", "OverlapParams", "PhysicalProperties", "Random", "Font" })
local EVENT_PARAMS = {
    Touched = { "Hit" }, TouchEnded = { "Hit" }, PlayerAdded = { "Player" },
    PlayerRemoving = { "Player" }, CharacterAdded = { "Character" },
    CharacterRemoving = { "Character" }, ChildAdded = { "Child" }, ChildRemoved = { "Child" },
    DescendantAdded = { "Descendant" }, DescendantRemoving = { "Descendant" },
    InputBegan = { "Input", "GameProcessed" }, InputEnded = { "Input", "GameProcessed" },
    InputChanged = { "Input", "GameProcessed" }, Heartbeat = { "DeltaTime" },
    RenderStepped = { "DeltaTime" }, Stepped = { "Time", "DeltaTime" },
    Changed = { "Property" }, Chatted = { "Message" }, OnClientEvent = { "Arg1", "Arg2", "Arg3" },
    MouseButton1Click = {}, Activated = { "Input" }, Died = {}, HealthChanged = { "Health" },
    FocusLost = { "EnterPressed" }, Triggered = { "Player" },
}

function PostProcess.IsObfuscatedName(n)
    if type(n) ~= "string" or n == "" then return false end
    if match(n, "^[Il1_]+$") and #n >= 3 then return true end
    if match(n, "^_0x%x+$") or match(n, "^_*0x") then return true end
    if match(n, "^l__.+__%d+$") then return true end
    if match(n, "%a%d+%a") and not match(n, "^[%u][%a]*%d+[A-Z]") then
        local okWords = Set({ "utf8", "int16", "int32", "int64", "base64", "md5", "sha256", "vector3", "vector2", "color3", "udim2" })
        local low = lower(n)
        for w in pairs(okWords) do if find(low, w, 1, true) then return false end end
        return true
    end
    if match(n, "^_[%l%d]+$") and find(n, "%d") then return true end
    local letters = gsub(n, "[^%a]", "")
    if #letters >= 5 then
        local vowels = #gsub(lower(letters), "[^aeiouy]", "")
        if vowels / #letters < 0.18 then return true end
        if match(lower(letters), "[^aeiouy][^aeiouy][^aeiouy][^aeiouy][^aeiouy]") then return true end
    end
    return false
end

local function Pascal(s)
    if type(s) ~= "string" then return nil end
    s = gsub(s, "[^%w_]", "_")
    s = gsub(s, "_+(%w)", function(c) return upper(c) end)
    s = gsub(s, "_", "")
    if s == "" then return nil end
    if match(s, "^%d") then s = "N" .. s end
    s = upper(sub(s, 1, 1)) .. sub(s, 2)
    if #s > 32 then s = sub(s, 1, 32) end
    return s
end

local function HintFromExpr(toks, S, a, b)
    if not a or not b or a > b then return nil end
    local first = toks[S[a]]
    local function V(i) return toks[S[i]] and toks[S[i]].v end
    if b > a and toks[S[b]] and toks[S[b]].t == "name" and V(b - 1) == "." then
        return Pascal(V(b))
    end
    for i = b, a, -1 do
        local v = V(i)
        if (v == "GetService" or v == "FindService") and V(i + 1) == "(" and toks[S[i + 2]] and toks[S[i + 2]].t == "str" then
            return Pascal(StringValue(toks[S[i + 2]]))
        end
        if v == "Instance" and V(i + 1) == "." and V(i + 2) == "new" and V(i + 3) == "(" and toks[S[i + 4]] and toks[S[i + 4]].t == "str" then
            return Pascal(StringValue(toks[S[i + 4]]))
        end
        if (v == "WaitForChild" or v == "FindFirstChild" or v == "FindFirstChildOfClass" or v == "FindFirstChildWhichIsA"
            or v == "FindFirstAncestor" or v == "FindFirstAncestorOfClass") and V(i + 1) == "(" and toks[S[i + 2]] and toks[S[i + 2]].t == "str" then
            return Pascal(StringValue(toks[S[i + 2]]))
        end
        if v == "Drawing" and V(i + 1) == "." and V(i + 2) == "new" and toks[S[i + 4]] and toks[S[i + 4]].t == "str" then
            return Pascal((StringValue(toks[S[i + 4]]) or "") .. "Drawing")
        end
        if DATATYPES[v] and V(i + 1) == "." and (V(i + 2) == "new" or V(i + 2) == "fromRGB" or V(i + 2) == "fromHSV") then
            return v
        end
    end
    local fv = first.v
    if fv == "require" then return "Module" end
    if fv == "loadstring" or fv == "load" then return "Chunk" end
    if fv == "pcall" or fv == "xpcall" then return "Success" end
    if fv == "function" then return "Callback" end
    if fv == "getgenv" or fv == "getrenv" or fv == "getfenv" then return "Env" end
    if fv == "getrawmetatable" or fv == "getmetatable" then return "Metatable" end
    if fv == "hookfunction" or fv == "hookmetamethod" or fv == "replaceclosure" then return "Original" end
    if fv == "newcclosure" then return "Closure" end
    if fv == "request" or fv == "http_request" then return "Response" end
    if fv == "tick" or (fv == "os" and (V(a + 2) == "clock" or V(a + 2) == "time")) then return "Time" end
    if fv == "tostring" then return "String" end
    if fv == "tonumber" then return "Number" end
    if fv == "#" then return "Length" end
    if fv == "not" then return "Flag" end
    if a == b then
        if first.t == "str" then return "String" end
        if first.t == "num" then return "Number" end
        if fv == "true" or fv == "false" then return "Flag" end
    end
    if fv == "{" then
        local depth, j = 0, a
        while j <= b do
            local v = V(j)
            if v == "{" then depth += 1 elseif v == "}" then depth -= 1 end
            if depth == 0 then break end
            j += 1
        end
        if j == b then return "Table" end
    end
    for i = a, b do
        local v = V(i)
        if v == "HttpGet" or v == "HttpGetAsync" or v == "HttpPost" or v == "HttpPostAsync" then return "Response" end
        if (v == "Connect" or v == "Once" or v == "ConnectParallel") and V(i - 1) == ":" then return "Connection" end
    end
    if fv == "math" then return "Number" end
    if fv == "string" or (fv == "table" and V(a + 2) == "concat") then return "String" end
    -- trailing member / method
    local lastV, prevV = V(b), V(b - 1)
    if toks[S[b]] and toks[S[b]].t == "name" and (prevV == ".") then
        return Pascal(lastV)
    end
    if lastV == ")" then
        -- find matching "("
        local depth, j = 0, b
        while j >= a do
            local v = V(j)
            if v == ")" then depth += 1 elseif v == "(" then depth -= 1 end
            if depth == 0 then break end
            j -= 1
        end
        local fname, sepV = V(j - 1), V(j - 2)
        if fname and toks[S[j - 1]] and toks[S[j - 1]].t == "name" and sepV == ":" then
            if fname == "Clone" then return "Clone" end
            if fname == "GetChildren" then return "Children" end
            if fname == "GetDescendants" then return "Descendants" end
            if fname == "GetPlayers" then return "PlayerList" end
            if match(fname, "^Get%u") then return Pascal(sub(fname, 4)) end
        end
    end
    return nil
end

-- index of first significant token after the statement starting at k
local BINOPS = Set({ "+", "-", "*", "/", "//", "%", "^", "..", "==", "~=", "<", ">", "<=", ">=",
    "and", "or", "=", ",", "(", "[", "{", ".", ":", "not", "#", "local", "function", "return",
    "+=", "-=", "*=", "/=", "..=", "in", "then", "do", "else", "elseif", "if", "while", "until" })
local CONT_NEXT = Set({ "+", "*", "/", "//", "%", "^", "..", "==", "~=", "<", ">", "<=", ">=",
    "and", "or", "=", ",", ".", ":", "(", "[", ")", "]", "}", "then", "do", "+=", "-=", "..=" })
local STMT_KW = Set({ "local", "if", "for", "while", "return", "end", "else", "elseif", "until",
    "function", "do", "repeat", "break" })

local function StartsStatement(toks, S, k)
    local t, p = toks[S[k]], toks[S[k - 1]]
    if not t then return true end
    if t.v == ";" then return true end
    if not p then return true end
    if p.v == ";" then return true end
    if STMT_KW[t.v] and t.v ~= "function" then return true end
    if t.nl > 0 and not BINOPS[p.v] and not CONT_NEXT[t.v] then return true end
    return false
end

function PostProcess.Rename(text, ctx, opts)
    local toks = Lex(text)
    local S = Significant(toks)
    local used = {}
    for ti, t in ipairs(toks) do
        if t.t == "name" then
            local pt = toks[ti - 1]
            if not (pt and (pt.v == "." or pt.v == ":")) then used[t.v] = true end
        end
    end
    for k in pairs(KEYWORDS) do used[k] = true end
    for k in pairs(KnownGlobals) do used[k] = true end
    local function Fresh(base)
        base = base or "Var"
        if not used[base] then used[base] = true return base end
        local sep = match(base, "%d$") and "_" or ""
        local n = 2
        while used[base .. sep .. n] do n += 1 end
        used[base .. sep .. n] = true
        return base .. sep .. n
    end
    local renameAll = opts and opts.RenameAll
    local function Decide(name, hint, fallback, rhsMethod)
        if name == "self" or name == "_" or name == "..." then return nil end
        if rhsMethod and hint and hint ~= name and match(name, "^" .. rhsMethod .. "%d*$") then
            return Fresh(hint)
        end
        local v1base = match(name, "^(%u%a+)_%d+")
        if v1base and V1_PREFIXES[v1base] then
            return hint and Fresh(hint) or nil
        end
        local numbered = match(name, "^(.-)_%d+$")
        if numbered and hint and numbered == hint then
            return Fresh(hint)
        end
        if PostProcess.IsObfuscatedName(name) then
            return Fresh(hint or fallback)
        end
        if #name <= 2 and not COMMON_SHORT[name] and hint then
            return Fresh(hint)
        end
        if renameAll and hint and name ~= hint and not match(name, "^" .. hint .. "%d*$") then
            return Fresh(hint)
        end
        return nil
    end

    local scopes = { {} }
    local blocks = {} -- { kind, popScope }
    local function Declare(rawIdx, newName)
        local name = toks[rawIdx].v
        local entry = { new = newName }
        scopes[#scopes][name] = entry
        if newName then
            toks[rawIdx].v = newName
            ctx.Stats.renamed += 1
        end
    end
    local function Resolve(name)
        for i = #scopes, 1, -1 do
            local e = scopes[i][name]
            if e then return e end
        end
        return nil
    end
    local function PushScope() scopes[#scopes + 1] = {} end
    local function PopScope() if #scopes > 1 then scopes[#scopes] = nil end end
    local function RenameInterp(tok)
        if tok.t ~= "istr" or not find(tok.v, "{", 1, true) then return end
        tok.v = gsub(tok.v, "(%b{})", function(seg)
            local inner = sub(seg, 2, -2)
            local itoks = Lex(inner)
            for ii, it in ipairs(itoks) do
                if it.t == "name" and not (itoks[ii - 1] and (itoks[ii - 1].v == "." or itoks[ii - 1].v == ":")) then
                    local e = Resolve(it.v)
                    if e and e.new then it.v = e.new end
                end
            end
            return "{" .. Emit(itoks) .. "}"
        end)
    end

    local pending = nil -- { names = { {raw, new} }, bracket, block }
    local pendingFor = nil
    local pendingUntil = false
    local bracket = 0
    local bracketStack = {}
    local k = 1
    -- statement end scanner for RHS hints
    local function StatementEnd(from)
        local depth, blockDepth, j = 0, 0, from
        while S[j] do
            local v = toks[S[j]].v
            if j > from and depth == 0 and blockDepth == 0 and StartsStatement(toks, S, j) and v ~= "end" then
                return j
            end
            if v == "(" or v == "[" or v == "{" then depth += 1
            elseif v == ")" or v == "]" or v == "}" then
                depth -= 1
                if depth < 0 then return j end
            elseif v == "function" or v == "do" or v == "then" or v == "repeat" then blockDepth += 1
            elseif v == "end" or v == "until" then
                if blockDepth == 0 then return j end
                blockDepth -= 1
            end
            j += 1
        end
        return j
    end
    local function SplitTopLevel(a, b)
        local parts, depth, start = {}, 0, a
        for j = a, b do
            local v = toks[S[j]].v
            if v == "(" or v == "[" or v == "{" or v == "function" then depth += 1
            elseif v == ")" or v == "]" or v == "}" or v == "end" then depth -= 1
            elseif v == "," and depth == 0 then
                parts[#parts + 1] = { start, j - 1 }
                start = j + 1
            end
        end
        parts[#parts + 1] = { start, b }
        return parts
    end
    local function ParseParams(openK, eventName, isMethod)
        -- S[openK] == "(" ; returns index of ")"
        local j = openK + 1
        local idx = 0
        local names = {}
        if isMethod then names[#names + 1] = { raw = nil, name = "self" } end
        while S[j] and toks[S[j]].v ~= ")" do
            local t = toks[S[j]]
            if t.t == "name" then
                idx += 1
                names[#names + 1] = { raw = S[j], name = t.v, idx = idx }
                j += 1
                if toks[S[j]] and toks[S[j]].v == ":" then
                    local depth = 0
                    while S[j] do
                        local v = toks[S[j]].v
                        if v == "(" or v == "{" or v == "<" then depth += 1 end
                        if v == ")" or v == "}" or v == ">" then
                            if depth == 0 then break end
                            depth -= 1
                        end
                        if v == "," and depth == 0 then break end
                        j += 1
                    end
                end
            else
                j += 1
            end
        end
        PushScope()
        local evNames = eventName and EVENT_PARAMS[eventName]
        for _, p in ipairs(names) do
            if p.raw then
                local hint = evNames and evNames[p.idx] or nil
                Declare(p.raw, Decide(p.name, hint, "Arg" .. p.idx))
            end
        end
        return j
    end

    while k <= #S do
        local i = S[k]
        local t = toks[i]
        local v = t.v
        -- activate pending local declarations at statement boundary
        if pending and bracket == pending.bracket and #blocks == pending.block and k > pending.from
            and StartsStatement(toks, S, k) then
            for _, d in ipairs(pending.names) do Declare(d.raw, d.new) end
            pending = nil
        end
        if pendingUntil and bracket == 0 and StartsStatement(toks, S, k) then
            PopScope()
            pendingUntil = false
        end
        local prev = toks[S[k - 1]]
        local prevV = prev and prev.v
        if v == "local" then
            local nxt = toks[S[k + 1]]
            if nxt and nxt.v == "function" then
                local nameTok = toks[S[k + 2]]
                if nameTok and nameTok.t == "name" then
                    Declare(S[k + 2], Decide(nameTok.v, nil, "Func"))
                end
                k += 3
                -- params
                if toks[S[k]] and toks[S[k]].v == "(" then
                    k = ParseParams(k, nil, false)
                    blocks[#blocks + 1] = { kind = "function", pop = true }
                end
                k += 1
                continue
            end
            -- local a, b <attr> : type = expr
            local names, j = {}, k + 1
            while toks[S[j]] and toks[S[j]].t == "name" do
                names[#names + 1] = { raw = S[j], name = toks[S[j]].v }
                j += 1
                if toks[S[j]] and toks[S[j]].v == "<" then
                    while toks[S[j]] and toks[S[j]].v ~= ">" do j += 1 end
                    j += 1
                end
                if toks[S[j]] and toks[S[j]].v == ":" then
                    j += 1
                    local depth = 0
                    while S[j] do
                        local tv = toks[S[j]].v
                        if tv == "(" or tv == "{" or tv == "<" then depth += 1 end
                        if tv == ")" or tv == "}" or tv == ">" then depth -= 1 end
                        if depth <= 0 and (tv == "," or tv == "=") then break end
                        if depth <= 0 and toks[S[j + 1]] and toks[S[j + 1]].nl > 0 and tv ~= "(" then j += 1 break end
                        j += 1
                    end
                end
                if toks[S[j]] and toks[S[j]].v == "," then j += 1 else break end
            end
            local hints = {}
            local rhsMethod = nil
            if toks[S[j]] and toks[S[j]].v == "=" then
                local e0 = StatementEnd(j + 1)
                for mm = e0 - 1, j + 1, -1 do
                    if toks[S[mm]].v == "(" and toks[S[mm - 1]] and toks[S[mm - 1]].t == "name"
                        and toks[S[mm - 2]] and toks[S[mm - 2]].v == ":" then
                        rhsMethod = toks[S[mm - 1]].v
                        break
                    end
                end
                local e = StatementEnd(j + 1)
                local parts = SplitTopLevel(j + 1, e - 1)
                for pi, part in ipairs(parts) do
                    hints[pi] = HintFromExpr(toks, S, part[1], part[2])
                end
                if #parts == 1 and #names >= 2 and hints[1] == "Success" then
                    hints[2] = "Result"
                end
            end
            local decls = {}
            for ni, nm in ipairs(names) do
                decls[#decls + 1] = { raw = nm.raw, new = Decide(nm.name, hints[ni], "Var", rhsMethod) }
            end
            pending = { names = decls, bracket = bracket, block = #blocks, from = j }
            k = j
            continue
        elseif v == "function" then
            local isMethod = false
            local eventName = nil
            local j = k + 1
            if toks[S[j]] and toks[S[j]].t == "name" then
                -- global/field function statement: first name is a reference
                local e = Resolve(toks[S[j]].v)
                if e and e.new then toks[S[j]].v = e.new end
                j += 1
                while toks[S[j]] and (toks[S[j]].v == "." or toks[S[j]].v == ":") do
                    if toks[S[j]].v == ":" then isMethod = true end
                    j += 2
                end
            elseif prevV == "(" and toks[S[k - 2]] and (toks[S[k - 2]].v == "Connect" or toks[S[k - 2]].v == "Once"
                or toks[S[k - 2]].v == "ConnectParallel") and toks[S[k - 4]] then
                eventName = toks[S[k - 4]].v
            end
            if toks[S[j]] and toks[S[j]].v == "(" then
                k = ParseParams(j, eventName, isMethod)
                blocks[#blocks + 1] = { kind = "function", pop = true }
            end
            k += 1
            continue
        elseif v == "for" then
            local names, j = {}, k + 1
            while toks[S[j]] and toks[S[j]].t == "name" do
                names[#names + 1] = { raw = S[j], name = toks[S[j]].v }
                j += 1
                if toks[S[j]] and toks[S[j]].v == ":" then j += 2 end
                if toks[S[j]] and toks[S[j]].v == "," then j += 1 else break end
            end
            local isPairs = nil
            if toks[S[j]] and toks[S[j]].v == "in" then
                local f = toks[S[j + 1]] and toks[S[j + 1]].v
                isPairs = f
            end
            local hintsFor = {}
            if isPairs == "ipairs" then
                hintsFor = { "Index", "Value" }
            elseif isPairs then
                hintsFor = { "Key", "Value" }
            else
                hintsFor = { "Index" }
            end
            pendingFor = {}
            for ni, nm in ipairs(names) do
                pendingFor[#pendingFor + 1] = { raw = nm.raw, new = Decide(nm.name, hintsFor[ni], "Value") }
            end
            k = j
            continue
        elseif v == "do" then
            PushScope()
            blocks[#blocks + 1] = { kind = "do", pop = true }
            if pendingFor then
                for _, d in ipairs(pendingFor) do Declare(d.raw, d.new) end
                pendingFor = nil
            end
        elseif v == "then" then
            PushScope()
            blocks[#blocks + 1] = { kind = "then", pop = true }
        elseif v == "repeat" then
            PushScope()
            blocks[#blocks + 1] = { kind = "repeat", pop = true }
        elseif v == "else" then
            if #blocks > 0 then PopScope() end
            PushScope()
        elseif v == "elseif" then
            if #blocks > 0 then
                PopScope()
                blocks[#blocks] = nil
            end
        elseif v == "end" then
            if #blocks > 0 then
                blocks[#blocks] = nil
                PopScope()
            end
        elseif v == "until" then
            if #blocks > 0 then
                blocks[#blocks] = nil
                pendingUntil = true
            end
        elseif v == "(" or v == "[" or v == "{" then
            bracket += 1
            bracketStack[#bracketStack + 1] = v
        elseif v == ")" or v == "]" or v == "}" then
            bracket = math.max(0, bracket - 1)
            bracketStack[#bracketStack] = nil
        elseif t.t == "name" then
            local isField = prevV == "." or prevV == ":" or prevV == "::"
            local nxt = toks[S[k + 1]]
            local isKey = bracketStack[#bracketStack] == "{" and nxt and nxt.v == "="
                and (prevV == "{" or prevV == "," or prevV == ";")
            if not isField and not isKey then
                local e = Resolve(v)
                if e and e.new then t.v = e.new end
            end
        elseif t.t == "istr" then
            RenameInterp(t)
        end
        k += 1
    end
    return Emit(toks)
end

---------------------------------------------------------------------------
-- Pass: Syntax fixer
---------------------------------------------------------------------------
function PostProcess.SyntaxFix(text, ctx)
    local ok, ln, why = Check(text)
    if ok then return text end
    local lines = SplitLines(text)
    local lastKey, sameCount = nil, 0
    for _ = 1, 60 do
        local cur = concat(lines, "\n")
        ok, ln, why = Check(cur)
        if ok then
            return cur
        end
        why = why or ""
        local key = tostring(ln) .. why
        if key == lastKey then sameCount += 1 else sameCount = 0 end
        lastKey = key
        local action
        if sameCount == 0 and find(why, "Expected 'end'") and find(why, "<eof>") then
            lines[#lines + 1] = "end"
            action = "closed an unterminated block"
        elseif sameCount == 0 and find(why, "Expected '%)'") and find(why, "<eof>") then
            lines[#lines + 1] = ")"
            action = "closed an unterminated call"
        elseif sameCount == 0 and find(why, "Expected '}'") and find(why, "<eof>") then
            lines[#lines + 1] = "}"
            action = "closed an unterminated table"
        elseif ln and ((lines[ln] and find(lines[ln], "[^=~<>]=%s*$")) or (ln > 1 and lines[ln - 1] and find(lines[ln - 1], "[^=~<>]=%s*$"))) then
            local at = (lines[ln] and find(lines[ln], "[^=~<>]=%s*$")) and ln or ln - 1
            lines[at] = lines[at] .. " nil -- [aero] value was not captured at runtime"
            action = "reconstructed a dangling assignment as nil"
        elseif ln and lines[ln] and find(why, "got 'end'") and match(lines[ln], "^%s*end%s*[;,%)]*%s*$") then
            lines[ln] = "-- [aero syntax-fix] " .. lines[ln]
            action = "removed an extra 'end'"
        elseif ln and lines[ln] and not find(lines[ln], "%[=*%[") and not find(lines[ln], "%]=*%]") then
            lines[ln] = "-- [aero syntax-fix] " .. lines[ln]
            action = "commented out an unparsable line"
        elseif ln and ln > 1 and lines[ln - 1] and not find(lines[ln - 1], "%[=*%[") then
            lines[ln - 1] = "-- [aero syntax-fix] " .. lines[ln - 1]
            action = "commented out an unparsable line"
        else
            break
        end
        ctx.SyntaxFixes[#ctx.SyntaxFixes + 1] = format("line %s: %s (%s)", tostring(ln or "?"), action, why)
    end
    local final = concat(lines, "\n")
    if Check(final) then return final end
    ctx.SyntaxFixes[#ctx.SyntaxFixes + 1] = "could not fully repair the output; kept the original text"
    return text
end

---------------------------------------------------------------------------
-- Pass: Beautifier
---------------------------------------------------------------------------
local OPENERS = Set({ "function", "do", "then", "repeat", "{", "(", "[" })
local CLOSERS = Set({ "end", "until", "}", ")", "]" })
local SPACED_BIN = Set({ "=", "==", "~=", "<", ">", "<=", ">=", "+", "*", "/", "//", "%", "^", "..",
    "and", "or", "+=", "-=", "*=", "/=", "//=", "%=", "^=", "..=", "->" })
local VALUE_END = function(t)
    if not t then return false end
    return t.t == "name" or t.t == "num" or t.t == "str" or t.t == "lstr" or t.t == "istr"
        or t.v == ")" or t.v == "]" or t.v == "}" or t.v == "end" or t.v == "true"
        or t.v == "false" or t.v == "nil" or t.v == "..."
end


local function NeedSpace(prev, t, nxt, nxt2)
    if not prev then return false end
    local v, pv = t.v, prev.v
    if t.t == "com" or t.t == "lcom" then return true end
    if v == "," or v == ";" or v == ")" or v == "]" or v == "}" then
        return v == "}" and pv ~= "{" and prev.t == "com"
    end
    if pv == "(" or pv == "[" or pv == "{" then return false end
    if v == "." or pv == "." then return false end
    if v == ":" then
        if VALUE_END(prev) and nxt and nxt.t == "name" and nxt2
            and (nxt2.v == "(" or nxt2.t == "str" or nxt2.v == "{" or nxt2.t == "lstr") then
            t.colonCall = true
        end
        return false
    end
    if pv == ":" then return not prev.colonCall end
    if pv == "::" or v == "::" then return false end
    if pv == "#" then return false end
    if pv == "-" and prev.unary then return false end
    if v == "-" then
        if not VALUE_END(prev) then t.unary = true end
        return true
    end
    if v == "(" then
        if pv == "function" then return false end
        return not VALUE_END(prev)
    end
    if v == "[" then return not VALUE_END(prev) end
    if pv == "," or pv == ";" then return true end
    return true
end

function PostProcess.Beautify(text, ctx)
    local toks = Lex(text)
    local out = {}
    local stack = {}      -- booleans: counted toward indentation
    local counted = 0
    local lineHasCounted = false
    local prev = nil      -- previous emitted significant/comment token
    local atLineStart = true
    local blankRun = 0
    local function LeadingPops(startIdx)
        -- simulate pops of closers at the start of a line to compute its indent
        local c = counted
        local sp = #stack
        local idx = startIdx
        while toks[idx] do
            local tv = toks[idx].v
            if toks[idx].t == "kw" and (tv == "end" or tv == "until" or tv == "else" or tv == "elseif")
                or (toks[idx].t == "op" and (tv == "}" or tv == ")" or tv == "]")) then
                if sp > 0 then
                    if stack[sp] then c -= 1 end
                    sp -= 1
                end
                if tv == "else" or tv == "elseif" then break end
                idx += 1
                if toks[idx] and toks[idx].nl > 0 then break end
            else
                break
            end
        end
        return math.max(c, 0)
    end
    for i = 1, #toks do
        local t = toks[i]
        if t.t == "gone" then continue end
        if t.t == "eof" then break end
        local newline = (i > 1 and t.nl > 0)
        if newline then
            blankRun = t.nl - 1
            atLineStart = true
            lineHasCounted = false
        end
        if atLineStart then
            if i > 1 then
                out[#out + 1] = "\n"
                if blankRun > 0 then out[#out + 1] = "\n" end
            end
            out[#out + 1] = rep("    ", LeadingPops(i))
        else
            out[#out + 1] = NeedSpace(prev, t, toks[i + 1], toks[i + 2]) and " " or ""
        end
        -- drop trailing ';' at end of line when unambiguous
        if t.v == ";" then
            local nxt = toks[i + 1]
            local nextLineStartsParen = nxt and nxt.nl > 0 and (nxt.v == "(" or nxt.v == "[")
            if nxt and (nxt.nl > 0 or nxt.t == "eof") and not nextLineStartsParen then
                prev = t
                atLineStart = false
                continue
            end
        end
        out[#out + 1] = t.v
        atLineStart = false
        -- indentation bookkeeping
        local tv = t.v
        local isKw = t.t == "kw"
        local isOp = t.t == "op"
        local opens = (isKw and (tv == "function" or tv == "do" or tv == "then" or tv == "repeat" or tv == "else"))
            or (isOp and (tv == "{" or tv == "(" or tv == "["))
        local closes = (isKw and (tv == "end" or tv == "until" or tv == "else" or tv == "elseif"))
            or (isOp and (tv == "}" or tv == ")" or tv == "]"))
        if closes and #stack > 0 then
            if stack[#stack] then counted -= 1 end
            stack[#stack] = nil
        end
        if opens then
            local count = not lineHasCounted
            stack[#stack + 1] = count
            if count then
                counted += 1
                lineHasCounted = true
            end
        end
        if t.t ~= "com" then prev = t else prev = t end
    end
    local result = concat(out)
    result = gsub(result, "[ \t]+\n", "\n")
    return result
end

---------------------------------------------------------------------------
-- Pass: line commenter
---------------------------------------------------------------------------
local function Host(url)
    return match(url, "^https?://([^/%?#]+)") or url
end

local function CommentFor(line, api, classOf)
    local s = match(line, "^%s*(.-)%s*$")
    if s == "" or find(s, "^%-%-") or s == "end" or s == "else" or match(s, "^[%)%}%]]") then return nil end
    local parentTo = match(s, "%.Parent%s*=%s*(.+)$")
    if parentTo and not find(s, "^local ") then
        local target = match(parentTo, "GetService%(%s*[\"']([%w_]+)") or match(parentTo, "^([%w_%.]+)%s*;?$")
        return "parents the instance" .. (target and (" to " .. target) or "")
    end
    local svc = match(s, "GetService%(%s*[\"']([%w_]+)[\"']")
    local newCls = match(s, "Instance%.new%(%s*[\"']([%w_]+)[\"']")
    local url = match(s, "[\"'](https?://[^\"']+)[\"']")
    if find(s, "discord%.com/api/webhooks") or find(s, "discordapp%.com/api/webhooks") then
        return "sends data to a Discord webhook (possible exfiltration)"
    end
    if find(s, "HttpGet") or find(s, "HttpPost") or find(s, "^[%w_%.]*request%(") or find(s, "[=%s%(]request%(")
        or find(s, "http_request%(") or find(s, "syn%.request") or find(s, "http%.request") then
        if find(s, "^local [%w_]+ = loadstring%(") or find(s, "loadstring%(") then
            return "downloads code from " .. (url and Host(url) or "a URL") .. " and runs it"
        end
        return "HTTP request" .. (url and (" to " .. Host(url)) or "")
    end
    if find(s, "loadstring%(") or find(s, "^load%(") then return "compiles a code string at runtime" end
    if find(s, ":FireServer%(") then return "sends a RemoteEvent to the server" end
    if find(s, ":InvokeServer%(") then return "calls a RemoteFunction on the server (yields for reply)" end
    if find(s, ":FireAllClients%(") or find(s, ":FireClient%(") then return "sends a RemoteEvent to client(s)" end
    if svc then
        local extra = ""
        if api and api.IsService(svc) then
            extra = " (Roblox service)"
        end
        if newCls == nil and not find(s, "GetService%b()[%.:]") then return "gets the " .. svc .. " service" .. extra end
    end
    if newCls then
        if api and api.ClassExists(newCls) then
            local sup = api.Superclass(newCls)
            if not api.IsCreatable(newCls) then
                return "creates " .. newCls .. " (NotCreatable in the API dump — would error on Roblox)"
            end
            return "creates a new " .. newCls .. (sup and sup ~= "<<<ROOT>>>" and (" (inherits " .. sup .. ")") or "")
        end
        return "creates a new " .. newCls
    end
    if find(s, "^require%(") or find(s, "= require%(") then return "loads a ModuleScript / asset module" end
    local fsop = match(s, "^([%a]+file)%(") or match(s, "^(makefolder)%(") or match(s, "^(delfolder)%(") or match(s, "^(listfiles)%(")
        or match(s, "= ([%a]+file)%(")
    if fsop then return "executor file system: " .. fsop end
    if find(s, "setclipboard%(") or find(s, "toclipboard%(") then return "copies text to the clipboard" end
    if find(s, "hookmetamethod%(") then return "hooks a metamethod (namecall/index spoofing)" end
    if find(s, "hookfunction%(") or find(s, "replaceclosure%(") then return "hooks / replaces a function" end
    if find(s, "getrawmetatable%(") or find(s, "setreadonly%(") then return "unlocks a raw metatable" end
    if find(s, "getgc%(") or find(s, "getreg%(") or find(s, "getupvalue") or find(s, "getconstant") then
        return "inspects Lua internals (GC / registry / upvalues)"
    end
    if find(s, "queue_on_teleport%(") then return "queues code to run after teleport" end
    if find(s, ":Kick%(") then return "kicks the player" end
    if find(s, "TeleportService") and find(s, ":Teleport") then return "teleports the player" end
    if find(s, "mouse1click%(") or find(s, "keypress%(") or find(s, "VirtualInputManager") then return "simulates user input" end
    local ev = match(s, "%.([%w_]+):Connect%(") or match(s, "%.([%w_]+):Once%(") or match(s, "([%w_]+):Connect%(")
    if ev then return "connects a handler to the " .. ev .. " event" end
    if find(s, "^task%.wait%(") or find(s, "^wait%(") then return "yields" end
    if find(s, "^task%.spawn%(") or find(s, "^spawn%(") or find(s, "^task%.defer%(") or find(s, "^coroutine%.wrap%(") then return "starts a new thread" end
    if find(s, "^task%.delay%(") or find(s, "^delay%(") then return "schedules a delayed callback" end
    if find(s, "^print%(") or find(s, "^warn%(") then return "console output" end
    if find(s, "^error%(") then return "script errored here; execution stopped" end
    if find(s, "^if .* then end") then return "condition evaluated at runtime" end
    if find(s, "^getgenv%(%)%.") or find(s, "^_G%.") or find(s, "^shared%.") then return "sets a global shared between scripts" end
    if find(s, ":WaitForChild%(") then
        local nm = match(s, ".*:WaitForChild%(%s*[\"']([^\"']+)")
        return "waits for child " .. (nm and ("'" .. nm .. "'") or "")
    end
    if find(s, ":FindFirstChild%(") then return "looks up a child (may be nil)" end
    if find(s, "%.LocalPlayer%s*;?$") and find(s, "^local ") then return "the local player" end
    if find(s, "%.Character%s*;?$") and find(s, "^local ") then return "the local player's character" end
    if find(s, "^local function ") or find(s, "^function ") then return "defines a function" end
    if find(s, "^for ") then return "loop" end
    if find(s, "^while ") then return "loop (bounded by the logger)" end
    -- property assignment / method calls checked against the API dump
    if api then
        local obj, prop = match(s, "^([%w_%.]-)%.?([%w_]+)%s*=[^=]")
        if obj and prop and prop ~= "" and obj ~= "" and not find(s, "^local ") then
            local base = match(obj, "([%w_]+)$")
            local cls = base and classOf[base]
            if prop == "Parent" then return "parents the instance" end
            if cls then
                local m, owner = api.FindMember(cls, prop)
                if m and m.Type == "Property" then
                    return format("sets %s.%s (%s)%s", owner, prop, api.TypeName(m.ValueType) or "?", m.ReadOnly and " — read-only!" or "")
                end
            end
            local list = api.ClassesWithMember(prop)
            if #list > 0 then
                local m = api.FindMember(list[1], prop)
                if m and m.Type == "Property" then
                    return format("sets property %s (%s, e.g. on %s)", prop, api.TypeName(m.ValueType) or "?", list[1])
                end
            end
        end
        local meth = match(s, ".*:([%w_]+)%(")
        local mobj = meth and match(s, "([%w_]+):" .. meth .. "%(") or nil
        if meth then
            local cls = classOf[mobj]
            local m, owner
            if cls then m, owner = api.FindMember(cls, meth) end
            if not m then
                local list = api.ClassesWithMember(meth)
                if #list > 0 then
                    owner = list[1]
                    m = api.FindMember(owner, meth)
                end
            end
            if m and m.Type == "Function" then
                local rt = api.TypeName(m.ReturnType)
                return format("calls %s:%s()%s", owner, meth, (rt and rt ~= "null" and rt ~= "void") and (" -> " .. rt) or "")
            end
        end
    end
    return nil
end

function PostProcess.Comment(text, ctx, api)
    local toks = Lex(text)
    -- lines that are not safe to end with a comment (inside multi-line tokens)
    local unsafe = {}
    local hasComment = {}
    for _, t in ipairs(toks) do
        local nlv = CountNewlines(t.v)
        if nlv > 0 then
            for l = t.line, t.line + nlv - 1 do unsafe[l] = true end
        end
        if t.t == "com" or t.t == "lcom" then hasComment[t.line] = true end
    end
    local lines = SplitLines(text)
    local classOf = {}
    local added = 0
    for ln, l in ipairs(lines) do
        local var, svc = match(l, "^%s*local ([%w_]+)%s*=.-GetService%(%s*[\"']([%w_]+)")
        if var then classOf[var] = svc end
        local var2, cls = match(l, "^%s*local ([%w_]+)%s*=%s*Instance%.new%(%s*[\"']([%w_]+)")
        if var2 then classOf[var2] = cls end
        if not unsafe[ln] and not hasComment[ln] and #l < 400 then
            local c = CommentFor(l, api, classOf)
            for _, n in ipairs(ctx.LineNotes) do
                if find(l, n.key, 1, true) then
                    c = (c and (c .. "; ") or "") .. n.note
                    break
                end
            end
            if c then
                lines[ln] = l .. " -- " .. gsub(c, "\n", " ")
                added += 1
            end
        end
    end
    ctx.Stats.commented = added
    return concat(lines, "\n")
end

---------------------------------------------------------------------------
-- Behaviour tracer
---------------------------------------------------------------------------
local TRACE_RULES = {
    { "webhook", { "discord%.com/api/webhooks", "discordapp%.com/api/webhooks", "webhook" } },
    { "network", { "HttpGet", "HttpPost", "[^%w_]request%(", "^request%(", "http_request", "syn%.request", "http%.request", "WebSocket" } },
    { "codeload", { "loadstring%(", "^load%(", "require%(" } },
    { "remote", { ":FireServer%(", ":InvokeServer%(", ":FireClient", ":FireAllClients" } },
    { "filesystem", { "writefile%(", "readfile%(", "appendfile%(", "makefolder%(", "delfile%(", "delfolder%(", "listfiles%(", "isfile%(", "isfolder%(" } },
    { "clipboard", { "setclipboard%(", "toclipboard%(" } },
    { "hooks", { "hookfunction%(", "hookmetamethod%(", "replaceclosure%(", "getrawmetatable%(", "setreadonly%(", "newcclosure%(", "getnamecallmethod" } },
    { "introspection", { "getgc%(", "getreg%(", "getupvalue", "getconstant", "getsenv%(", "getscripts%(", "getconnections%(", "debug%.getinfo", "debug%.info" } },
    { "player", { ":Kick%(", ":Teleport", "queue_on_teleport", "TeleportService", "Chat", "SayMessageRequest" } },
    { "input", { "mouse1click", "mouse1press", "keypress", "keyrelease", "VirtualInputManager", "mousemoverel", "firetouchinterest", "fireclickdetector", "fireproximityprompt", "firesignal" } },
    { "character", { "WalkSpeed", "JumpPower", "JumpHeight", "%.Health", "HumanoidRootPart", "%.CFrame%s*=", "Noclip", "CanCollide" } },
    { "ui", { "ScreenGui", "CoreGui", "gethui", "Drawing%.new", "PlayerGui", "TextLabel", "TextButton", "Frame" } },
    { "instance", { "Instance%.new%(" } },
    { "service", { "GetService%(" } },
    { "timing", { "task%.wait", "^wait%(", "task%.delay", "task%.spawn", "spawn%(", "Heartbeat", "RenderStepped" } },
    { "error", { "^error%(", "attempt to" } },
}
local RISK = {
    webhook = "data sent to a Discord webhook",
    codeload = "downloads/compiles code at runtime",
    clipboard = "writes to the clipboard",
    filesystem = "touches the executor file system",
    hooks = "hooks functions / metatables",
    player = "kicks / teleports / chats as the player",
    input = "simulates user input",
}
local ORDER = { "webhook", "network", "codeload", "remote", "filesystem", "clipboard", "hooks",
    "introspection", "player", "input", "character", "ui", "instance", "service", "timing", "error" }

function PostProcess.Trace(text)
    local lines = SplitLines(text)
    local events, counts, first = {}, {}, {}
    local unsafeToks = Lex(text)
    local inMulti = {}
    for _, t in ipairs(unsafeToks) do
        local nlv = CountNewlines(t.v)
        if nlv > 0 and t.t ~= "com" then
            for l = t.line + 1, t.line + nlv do inMulti[l] = true end
        end
    end
    for ln, l in ipairs(lines) do
        if inMulti[ln] then continue end
        local code = gsub(l, "%s*%-%- .*$", "")
        code = match(code, "^%s*(.-)%s*$")
        if code == "" or find(code, "^%-%-") then continue end
        for _, rule in ipairs(TRACE_RULES) do
            local hit = false
            for _, p in ipairs(rule[2]) do
                if find(code, p) then hit = true break end
            end
            if hit then
                local cat = rule[1]
                counts[cat] = (counts[cat] or 0) + 1
                first[cat] = first[cat] or ln
                events[#events + 1] = { line = ln, cat = cat, code = code }
                break
            end
        end
    end
    return { events = events, counts = counts, first = first }
end

---------------------------------------------------------------------------
-- Report / header
---------------------------------------------------------------------------
local function SafeComment(s)
    s = gsub(s, "%]==%]", "] ==]")
    s = gsub(s, "[%c]", " ")
    return s
end

local function BuildAnalysis(ctx, trace, offset, opts)
    local L = {}
    local function A(s) L[#L + 1] = SafeComment(s) end
    L[#L + 1] = "--[==[ aero LOGGER 1.2 analysis"
    local st = ctx.Stats
    A(format("  passes   : %s", concat(ctx.Ran, ", ")))
    if #ctx.Reverted > 0 then A("  reverted : " .. concat(ctx.Reverted, ", ") .. " (would have broken syntax)") end
    A(format("  decoder  : %d strings decoded/folded", st.decoded))
    A(format("  devirt   : %d env/constant sites resolved%s", st.devirtualized,
        #ctx.Pools > 0 and format(", %d constant pool(s)", #ctx.Pools) or ""))
    local envList = {}
    for k, n in pairs(ctx.EnvResolved) do envList[#envList + 1] = k .. " x" .. n end
    sort(envList)
    if #envList > 0 then A("             env refs devirtualized: " .. concat(envList, ", ")) end
    A(format("  rebuild  : %d constructs reconstructed, %d locals renamed, %d lines commented",
        st.reconstructed, st.renamed, st.commented or 0))
    local valid = Check(ctx.FinalText or "")
    A("  syntax   : " .. (valid and "output compiles" or "output does not compile") ..
        (#ctx.SyntaxFixes > 0 and format(" (%d fix%s applied)", #ctx.SyntaxFixes, #ctx.SyntaxFixes == 1 and "" or "es") or ""))
    for i = 1, math.min(#ctx.SyntaxFixes, 6) do A("             " .. ctx.SyntaxFixes[i]) end
    local sc = ctx.Static
    if sc then
        A("")
        A("  static devirtualizer (input):")
        A(format("    vm       : %s", sc.vm or "none detected"))
        A(format("    input    : %d bytes, %d string constants, %d constant pool(s)", sc.bytes, sc.strings, sc.pools))
        if #sc.envRefs > 0 then
            local shown = {}
            for i = 1, math.min(#sc.envRefs, 40) do shown[i] = sc.envRefs[i] end
            A("    env refs : " .. concat(shown, ", ") .. (#sc.envRefs > 40 and format(" (+%d more)", #sc.envRefs - 40) or ""))
        end
        for i = 1, math.min(#sc.urls, 8) do A("    url      : " .. sub(sc.urls[i], 1, 120)) end
    end
    if #ctx.Notes > 0 or #ctx.NilFailures > 0 then
        A("")
        A("  reconstruction:")
        for i = 1, math.min(#ctx.Notes, 12) do A("    " .. ctx.Notes[i]) end
        for _, key in ipairs(ctx.NilFailures) do
            A(format("    run stopped indexing nil with '%s': the value before '.%s' was nil " ..
                "(missing instance/child or a value the env did not provide)", key, key))
        end
    end
    if trace and #trace.events > 0 then
        A("")
        A("  behavior trace:")
        for _, cat in ipairs(ORDER) do
            local n = trace.counts[cat]
            if n then
                A(format("    %-14s %4d   first at line %d", cat, n, trace.first[cat] + offset))
            end
        end
        local risks = {}
        for _, cat in ipairs(ORDER) do
            if trace.counts[cat] and RISK[cat] then risks[#risks + 1] = RISK[cat] end
        end
        if #risks > 0 then A("    flags          : " .. concat(risks, "; ")) end
        A("  timeline:")
        local maxEvents = opts.TraceLimit or 60
        for i = 1, math.min(#trace.events, maxEvents) do
            local e = trace.events[i]
            local code = e.code
            if #code > 90 then code = sub(code, 1, 87) .. "..." end
            A(format("    #%03d  L%-5d %-13s %s", i, e.line + offset, "[" .. e.cat .. "]", code))
        end
        if #trace.events > maxEvents then A(format("    ... %d more events", #trace.events - maxEvents)) end
    end
    L[#L + 1] = "]==]"
    return L
end

function PostProcess.BrandHeader(seconds, links)
    return "--[[\nDeobfuscated by Honeypot Aero.\n"
        .. "\tbot = Honeypot Aero;\n"
        .. "\ttime_taken = " .. seconds .. ";\n"
        .. "\tlinks = " .. links .. ";\n"
        .. "\n]]"
end

local function CountLinks(text)
    local seen, n = {}, 0
    for url in string.gmatch(text, "https?://[%w%-%._~:/%?#@!%$&%*%+,;=%%]+") do
        if not seen[url] then
            seen[url] = true
            n += 1
        end
    end
    return n
end

---------------------------------------------------------------------------
-- Pipeline
---------------------------------------------------------------------------
function PostProcess.Run(text, opts)
    opts = opts or {}
    local api = opts.Api
    local ctx = {
        Stats = { decoded = 0, devirtualized = 0, reconstructed = 0, renamed = 0, commented = 0 },
        LineNotes = {}, Pools = {}, EnvResolved = {}, SyntaxFixes = {}, NilFailures = {},
        Notes = opts.Notes or {}, Ran = {}, Reverted = {}, Errors = {},
    }
    local started = os.clock()
    local budget = opts.TimeBudget or 25
    local heavyOk = #text <= (opts.HeavyLimit or 3 * 1024 * 1024)
    local function Stage(name, enabled, fn, heavy)
        if not enabled then return end
        if heavy and not heavyOk then
            ctx.Reverted[#ctx.Reverted + 1] = name .. " (skipped: output too large)"
            return
        end
        if os.clock() - started > budget then
            ctx.Reverted[#ctx.Reverted + 1] = name .. " (skipped: time budget)"
            return
        end
        local before = Check(text)
        local ok, result = pcall(fn, text)
        if not ok then
            ctx.Errors[#ctx.Errors + 1] = name .. ": " .. tostring(result)
            ctx.Reverted[#ctx.Reverted + 1] = name .. " (crashed)"
            return
        end
        if type(result) ~= "string" then return end
        if before and not Check(result) then
            ctx.Reverted[#ctx.Reverted + 1] = name
            return
        end
        text = result
        ctx.Ran[#ctx.Ran + 1] = name
    end
    if opts.Source then
        local ok, scan = pcall(PostProcess.StaticScan, opts.Source, api)
        if ok then ctx.Static = scan end
    end
    Stage("syntax-fix", opts.SyntaxFix ~= false, function(t) return PostProcess.SyntaxFix(t, ctx) end, true)
    Stage("decoder", opts.Decode ~= false, function(t) return PostProcess.Decode(t, ctx) end, true)
    Stage("devirtualizer", opts.Devirt ~= false, function(t) return PostProcess.Devirtualize(t, ctx) end, true)
    if opts.Decode ~= false and opts.Devirt ~= false and ctx.Stats.devirtualized > 0 then
        Stage("decoder(2)", true, function(t) return PostProcess.Decode(t, ctx) end, true)
    end
    Stage("reconstruct", opts.Reconstruct ~= false, function(t) return PostProcess.Reconstruct(t, ctx) end, true)
    Stage("renamer", opts.Rename ~= false, function(t) return PostProcess.Rename(t, ctx, opts) end, true)
    Stage("beautifier", opts.Beautify ~= false, function(t) return PostProcess.Beautify(t, ctx) end, true)
    Stage("comments", opts.Comments ~= false, function(t) return PostProcess.Comment(t, ctx, api) end, true)
    if opts.SyntaxFix ~= false and not Check(text) then
        Stage("syntax-fix(final)", true, function(t) return PostProcess.SyntaxFix(t, ctx) end, true)
    end
    ctx.FinalText = text
    local trace = nil
    if opts.Trace ~= false then
        local ok, tr = pcall(PostProcess.Trace, text)
        if ok then trace = tr end
    end
    local seconds = opts.Seconds or math.floor((os.clock() - started) * 1000) / 1000
    local header = PostProcess.BrandHeader(seconds, CountLinks(text))
    local headerLines = #SplitLines(header)
    local analysis = {}
    if opts.Analysis ~= false then
        local probe = BuildAnalysis(ctx, trace, 0, opts)
        local offset = headerLines + #probe
        analysis = BuildAnalysis(ctx, trace, offset, opts)
    end
    local body = #analysis > 0 and (concat(analysis, "\n") .. "\n" .. text) or text
    return header .. "\n" .. body, ctx
end

return PostProcess
