local success = pcall(function()
    local a = {3, 4, 5, 6, 7}
    local b = {}
    table.move(a, 2, 4, 1, b)
    assert(b[1] == 4)
    assert(b[2] == 5)
    assert(b[3] == 6)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
