local success = pcall(function()
    local x = 5 + 0.49
    assert(math.floor(x) == 5)
    assert(math.ceil(x) == 6)
    assert(math.round(5+0.6) == 6)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
