local success = pcall(function()
    local a = {6, 7, 8, 9, 10}
    local b = {}
    table.move(a, 2, 4, 1, b)
    assert(b[1] == 7)
    assert(b[2] == 8)
    assert(b[3] == 9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
