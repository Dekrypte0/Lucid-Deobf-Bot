local success = pcall(function()
    local a = {1, 2, 3, 4, 5}
    local b = {}
    table.move(a, 2, 4, 1, b)
    assert(b[1] == 2)
    assert(b[2] == 3)
    assert(b[3] == 4)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
