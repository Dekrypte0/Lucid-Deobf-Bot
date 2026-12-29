local success = pcall(function()
    local x = 4 + 0.49
    assert(math.floor(x) == 4)
    assert(math.ceil(x) == 5)
    assert(math.round(4+0.6) == 5)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
