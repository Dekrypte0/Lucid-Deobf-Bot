local success = pcall(function()
    local a = {4, 5, 6, 7, 8}
    local b = {}
    table.move(a, 2, 4, 1, b)
    assert(b[1] == 5)
    assert(b[2] == 6)
    assert(b[3] == 7)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
