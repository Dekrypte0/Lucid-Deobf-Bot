local success = pcall(function()
    local a = Vector3.new(3, 4, 5)
    local b = Vector3.new(6, 7, 8)
    local c = a + b
    assert(c == Vector3.new(9, 11, 13))
    assert(c - b == a)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
