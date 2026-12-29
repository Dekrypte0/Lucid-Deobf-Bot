local success = pcall(function()
    local x = 9 + 0.49
    assert(math.floor(x) == 9)
    assert(math.ceil(x) == 10)
    assert(math.round(9+0.6) == 10)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
