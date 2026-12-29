local success = pcall(function()
    local a = {2, 3, 4, 5, 6}
    local b = {}
    table.move(a, 2, 4, 1, b)
    assert(b[1] == 3)
    assert(b[2] == 4)
    assert(b[3] == 5)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
