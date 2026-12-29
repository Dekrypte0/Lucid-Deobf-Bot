local success = pcall(function()
    local a = {5, 6, 7, 8, 9}
    local b = {}
    table.move(a, 2, 4, 1, b)
    assert(b[1] == 6)
    assert(b[2] == 7)
    assert(b[3] == 8)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
