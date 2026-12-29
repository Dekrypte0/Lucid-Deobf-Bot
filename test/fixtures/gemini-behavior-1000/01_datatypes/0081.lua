local success = pcall(function()
    local a = Vector3.new(9, 10, 11)
    local b = Vector3.new(12, 13, 14)
    local c = a + b
    assert(c == Vector3.new(21, 23, 25))
    assert(c - b == a)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
