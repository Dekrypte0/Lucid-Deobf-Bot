local success = pcall(function()
    local t = table.create(5, 6)
    assert(#t == 5)
    for i = 1, 5 do assert(t[i] == 6) end
    t[3] = 105
    assert(t[3] == 105)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
