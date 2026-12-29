local success = pcall(function()
    local a = Vector3.new(10, 11, 12)
    local b = Vector3.new(13, 14, 15)
    local c = a + b
    assert(c == Vector3.new(23, 25, 27))
    assert(c - b == a)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
