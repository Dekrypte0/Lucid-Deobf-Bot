local success = pcall(function()
    local t = table.create(5, 7)
    assert(#t == 5)
    for i = 1, 5 do assert(t[i] == 7) end
    t[3] = 106
    assert(t[3] == 106)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
