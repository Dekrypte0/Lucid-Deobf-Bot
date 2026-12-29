local success = pcall(function()
    local x = 3 + 0.49
    assert(math.floor(x) == 3)
    assert(math.ceil(x) == 4)
    assert(math.round(3+0.6) == 4)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
