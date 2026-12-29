local success = pcall(function()
    local a = Vector3.new(4, 5, 6)
    local b = Vector3.new(7, 8, 9)
    local c = a + b
    assert(c == Vector3.new(11, 13, 15))
    assert(c - b == a)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
