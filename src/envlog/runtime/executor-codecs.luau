-- The donor's base64 layout is retained; hashes and LZ4 use real encodings.
local MAX_BYTES = 1048576
local function input(value, name, maximum)
    if type(value) ~= "string" then error(name .. ": string expected", 3) end
    if #value > (maximum or MAX_BYTES) then error(name .. ": byte limit reached", 3) end
    return value
end
local B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
local decode = {}
for i = 1, #B64 do decode[B64:byte(i)] = i - 1 end
local function base64encode(value)
    value = input(value, "base64encode")
    local out = {}
    for i = 1, #value, 3 do
        local a, b, c = value:byte(i, i + 2)
        local n = a * 65536 + (b or 0) * 256 + (c or 0)
        local x, y, z, w = math.floor(n / 262144) % 64, math.floor(n / 4096) % 64,
            math.floor(n / 64) % 64, n % 64
        out[#out + 1] = B64:sub(x + 1, x + 1) .. B64:sub(y + 1, y + 1)
            .. (b and B64:sub(z + 1, z + 1) or "=") .. (c and B64:sub(w + 1, w + 1) or "=")
    end
    return table.concat(out)
end
local function base64decode(value)
    value = input(value, "base64decode", math.ceil(MAX_BYTES / 3) * 4)
    if #value % 4 ~= 0 then error("base64decode: invalid length", 2) end
    local out = {}
    for i = 1, #value, 4 do
        local a, b, c, d = value:byte(i, i + 3)
        local x, y, z, w = decode[a], decode[b], decode[c], decode[d]
        local padding = d == 61 and (c == 61 and 2 or 1) or 0
        if not x or not y or (not z and c ~= 61) or (not w and d ~= 61)
            or (c == 61 and d ~= 61) or (padding > 0 and i + 3 ~= #value)
            or (padding == 2 and y % 16 ~= 0) or (padding == 1 and z % 4 ~= 0) then
            error("base64decode: invalid encoding", 2)
        end
        local n = x * 262144 + y * 4096 + (z or 0) * 64 + (w or 0)
        out[#out + 1] = string.char(math.floor(n / 65536), math.floor(n / 256) % 256, n % 256):sub(1, 3 - padding)
    end
    local result = table.concat(out)
    if #result > MAX_BYTES then error("base64decode: byte limit reached", 2) end
    return result
end

local band, bxor, bnot, rshift, rrotate = bit32.band, bit32.bxor, bit32.bnot, bit32.rshift, bit32.rrotate
local K = {
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
}
local function sha256(value)
    input(value, "hash")
    local bytes = #value
    value ..= "\128" .. string.rep("\0", (55 - bytes) % 64) .. string.pack(">I4I4", 0, bytes * 8)
    local h = {0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19}
    local w = table.create(64, 0)
    for start = 1, #value, 64 do
        for i = 1, 16 do w[i] = string.unpack(">I4", value, start + (i - 1) * 4) end
        for i = 17, 64 do
            local a, b = w[i - 15], w[i - 2]
            local s0 = bxor(rrotate(a, 7), rrotate(a, 18), rshift(a, 3))
            local s1 = bxor(rrotate(b, 17), rrotate(b, 19), rshift(b, 10))
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) % 4294967296
        end
        local a,b,c,d,e,f,g,j = table.unpack(h)
        for i = 1, 64 do
            local s1 = bxor(rrotate(e, 6), rrotate(e, 11), rrotate(e, 25))
            local ch = bxor(band(e, f), band(bnot(e), g))
            local t1 = (j + s1 + ch + K[i] + w[i]) % 4294967296
            local s0 = bxor(rrotate(a, 2), rrotate(a, 13), rrotate(a, 22))
            local maj = bxor(band(a, b), band(a, c), band(b, c))
            j,g,f,e,d,c,b,a = g,f,e,(d + t1) % 4294967296,c,b,a,(t1 + s0 + maj) % 4294967296
        end
        for i, v in ipairs({a,b,c,d,e,f,g,j}) do h[i] = (h[i] + v) % 4294967296 end
    end
    local out = {}
    for i, v in ipairs(h) do out[i] = string.format("%08x", v) end
    return table.concat(out)
end

local function lengthBytes(value)
    return string.rep("\255", math.floor(value / 255)) .. string.char(value % 255)
end
local function lz4compress(value)
    value = input(value, "lz4compress")
    local out, dictionary = {}, {}
    local cursor, anchor, size = 1, 1, #value
    -- LZ4 requires a final literal run of at least five bytes.
    while cursor <= size - 11 do
        local key = value:sub(cursor, cursor + 3)
        local previous = dictionary[key]
        dictionary[key] = cursor
        if previous and cursor - previous <= 65535 then
            local count = 4
            while cursor + count <= size - 5 and value:byte(previous + count) == value:byte(cursor + count) do count += 1 end
            local literal, match = cursor - anchor, count - 4
            out[#out + 1] = string.char(math.min(15, literal) * 16 + math.min(15, match))
            if literal >= 15 then out[#out + 1] = lengthBytes(literal - 15) end
            out[#out + 1] = value:sub(anchor, cursor - 1)
            out[#out + 1] = string.pack("<I2", cursor - previous)
            if match >= 15 then out[#out + 1] = lengthBytes(match - 15) end
            cursor += count
            anchor = cursor
        else cursor += 1 end
    end
    local literal = size - anchor + 1
    out[#out + 1] = string.char(math.min(15, literal) * 16)
    if literal >= 15 then out[#out + 1] = lengthBytes(literal - 15) end
    out[#out + 1] = value:sub(anchor)
    local compressed = table.concat(out)
    if #compressed >= size then return string.pack("<I4I4I4", 0, size, 0) .. value end
    return string.pack("<I4I4I4", #compressed, size, 0) .. compressed
end
local function lz4decompress(value)
    value = input(value, "lz4decompress", MAX_BYTES + math.ceil(MAX_BYTES / 255) + 32)
    if #value < 12 then error("lz4decompress: truncated header", 2) end
    local compressed, size, reserved = string.unpack("<I4I4I4", value)
    if size > MAX_BYTES or reserved ~= 0 then error("lz4decompress: invalid header", 2) end
    if compressed == 0 then
        if #value ~= size + 12 then error("lz4decompress: invalid stored size", 2) end
        return value:sub(13)
    end
    if #value ~= compressed + 12 then error("lz4decompress: invalid compressed size", 2) end
    local output, cursor, written = buffer.create(size), 13, 0
    local function extended(count)
        if count == 15 then
            local extra
            repeat
                extra = value:byte(cursor)
                if not extra then error("lz4decompress: truncated length", 3) end
                cursor += 1
                count += extra
                if count > size then error("lz4decompress: output limit reached", 3) end
            until extra ~= 255
        end
        return count
    end
    while cursor <= #value do
        local token = value:byte(cursor)
        cursor += 1
        local literal = extended(math.floor(token / 16))
        if cursor + literal - 1 > #value or written + literal > size then error("lz4decompress: invalid literal run", 2) end
        buffer.writestring(output, written, value:sub(cursor, cursor + literal - 1))
        cursor += literal
        written += literal
        if cursor > #value then break end
        if cursor + 1 > #value then error("lz4decompress: truncated offset", 2) end
        local distance = string.unpack("<I2", value, cursor)
        cursor += 2
        if distance == 0 or distance > written then error("lz4decompress: invalid offset", 2) end
        local count = extended(token % 16) + 4
        if written + count > size then error("lz4decompress: output size exceeded", 2) end
        for offset = 0, count - 1 do
            buffer.writeu8(output, written + offset, buffer.readu8(output, written + offset - distance))
        end
        written += count
    end
    if written ~= size then error("lz4decompress: output size mismatch", 2) end
    return buffer.tostring(output)
end
return { base64encode = base64encode, base64decode = base64decode, sha256 = sha256,
    lz4compress = lz4compress, lz4decompress = lz4decompress }
