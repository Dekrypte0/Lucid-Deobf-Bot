local success = pcall(function()
    local t = table.create(5, 9)
    assert(#t == 5)
    for i = 1, 5 do assert(t[i] == 9) end
    t[3] = 108
    assert(t[3] == 108)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
