local success = pcall(function()
    local x = 2 + 0.49
    assert(math.floor(x) == 2)
    assert(math.ceil(x) == 3)
    assert(math.round(2+0.6) == 3)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
