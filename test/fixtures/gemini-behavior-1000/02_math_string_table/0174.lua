local success = pcall(function()
    local t = table.create(5, 8)
    assert(#t == 5)
    for i = 1, 5 do assert(t[i] == 8) end
    t[3] = 107
    assert(t[3] == 107)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
