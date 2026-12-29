local success = pcall(function()
    local x = 7 + 0.49
    assert(math.floor(x) == 7)
    assert(math.ceil(x) == 8)
    assert(math.round(7+0.6) == 8)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
