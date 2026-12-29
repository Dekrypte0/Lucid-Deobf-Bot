local success = pcall(function()
    local a = Vector3.new(2, 3, 4)
    local b = Vector3.new(5, 6, 7)
    local c = a + b
    assert(c == Vector3.new(7, 9, 11))
    assert(c - b == a)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
