local success = pcall(function()
    local t = table.create(5, 3)
    assert(#t == 5)
    for i = 1, 5 do assert(t[i] == 3) end
    t[3] = 102
    assert(t[3] == 102)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
