local success = pcall(function()
    local a = {9, 10, 11, 12, 13}
    local b = {}
    table.move(a, 2, 4, 1, b)
    assert(b[1] == 10)
    assert(b[2] == 11)
    assert(b[3] == 12)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
