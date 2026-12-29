local success = pcall(function()
    local a = Vector3.new(7, 8, 9)
    local b = Vector3.new(10, 11, 12)
    local c = a + b
    assert(c == Vector3.new(17, 19, 21))
    assert(c - b == a)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
