local success = pcall(function()
    local a = {10, 11, 12, 13, 14}
    local b = {}
    table.move(a, 2, 4, 1, b)
    assert(b[1] == 11)
    assert(b[2] == 12)
    assert(b[3] == 13)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
