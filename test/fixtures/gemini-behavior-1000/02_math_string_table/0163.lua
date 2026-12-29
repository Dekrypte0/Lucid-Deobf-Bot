local success = pcall(function()
    local x = 305419903
    local y = bit32.bxor(x, 0x00FF00FF)
    assert(bit32.bxor(y, 0x00FF00FF) == x)
    assert(bit32.band(x, 0xFFFFFFFF) == x)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
