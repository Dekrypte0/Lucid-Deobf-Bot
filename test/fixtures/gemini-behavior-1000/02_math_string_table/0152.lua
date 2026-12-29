local success = pcall(function()
    local x = 6 + 0.49
    assert(math.floor(x) == 6)
    assert(math.ceil(x) == 7)
    assert(math.round(6+0.6) == 7)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
