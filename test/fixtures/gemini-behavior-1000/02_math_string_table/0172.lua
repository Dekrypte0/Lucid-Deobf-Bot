local success = pcall(function()
    local x = 8 + 0.49
    assert(math.floor(x) == 8)
    assert(math.ceil(x) == 9)
    assert(math.round(8+0.6) == 9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
