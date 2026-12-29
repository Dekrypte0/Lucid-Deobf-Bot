local success = pcall(function()
    local x = math.clamp(15, -5, 12)
    assert(x >= -5 and x <= 12)
    assert(math.clamp(-100, -5, 12) == -5)
    assert(math.clamp(100, -5, 12) == 12)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
