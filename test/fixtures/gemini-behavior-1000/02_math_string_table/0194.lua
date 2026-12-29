local success = pcall(function()
    local t = table.create(5, 10)
    assert(#t == 5)
    for i = 1, 5 do assert(t[i] == 10) end
    t[3] = 109
    assert(t[3] == 109)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
