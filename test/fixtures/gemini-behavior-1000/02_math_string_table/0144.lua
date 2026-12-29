local success = pcall(function()
    local t = table.create(5, 5)
    assert(#t == 5)
    for i = 1, 5 do assert(t[i] == 5) end
    t[3] = 104
    assert(t[3] == 104)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
