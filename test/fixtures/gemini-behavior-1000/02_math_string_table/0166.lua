local success = pcall(function()
    local a = {7, 8, 9, 10, 11}
    local b = {}
    table.move(a, 2, 4, 1, b)
    assert(b[1] == 8)
    assert(b[2] == 9)
    assert(b[3] == 10)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
