local success = pcall(function()
    local a = Vector3.new(6, 7, 8)
    local b = Vector3.new(9, 10, 11)
    local c = a + b
    assert(c == Vector3.new(15, 17, 19))
    assert(c - b == a)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
