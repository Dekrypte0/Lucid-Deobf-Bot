local success = pcall(function()
    local c = Color3.fromRGB(136, 248, 120)
    local r, g, b = c:ToHSV()
    local rebuilt = Color3.fromHSV(r, g, b)
    assert(math.abs(rebuilt.R - c.R) < 1e-6)
    assert(math.abs(rebuilt.G - c.G) < 1e-6)
    assert(math.abs(rebuilt.B - c.B) < 1e-6)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
