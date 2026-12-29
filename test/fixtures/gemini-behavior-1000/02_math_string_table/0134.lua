local success = pcall(function()
    local t = table.create(5, 4)
    assert(#t == 5)
    for i = 1, 5 do assert(t[i] == 4) end
    t[3] = 103
    assert(t[3] == 103)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
