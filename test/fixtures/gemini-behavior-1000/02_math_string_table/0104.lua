local success = pcall(function()
    local t = table.create(5, 1)
    assert(#t == 5)
    for i = 1, 5 do assert(t[i] == 1) end
    t[3] = 100
    assert(t[3] == 100)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
