local success = pcall(function()
    local x = 1 + 0.49
    assert(math.floor(x) == 1)
    assert(math.ceil(x) == 2)
    assert(math.round(1+0.6) == 2)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
