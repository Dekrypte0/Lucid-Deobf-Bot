local success = pcall(function()
    local t = table.create(5, 2)
    assert(#t == 5)
    for i = 1, 5 do assert(t[i] == 2) end
    t[3] = 101
    assert(t[3] == 101)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
