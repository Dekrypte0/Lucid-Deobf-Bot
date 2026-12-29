local success = pcall(function()
    local x = 10 + 0.49
    assert(math.floor(x) == 10)
    assert(math.ceil(x) == 11)
    assert(math.round(10+0.6) == 11)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
