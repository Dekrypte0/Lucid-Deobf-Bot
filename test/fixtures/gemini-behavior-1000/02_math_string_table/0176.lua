local success = pcall(function()
    local a = {8, 9, 10, 11, 12}
    local b = {}
    table.move(a, 2, 4, 1, b)
    assert(b[1] == 9)
    assert(b[2] == 10)
    assert(b[3] == 11)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
