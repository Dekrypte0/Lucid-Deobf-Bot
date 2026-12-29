local success = pcall(function()
    local a = Vector3.new(1, 2, 3)
    local b = Vector3.new(4, 5, 6)
    local c = a + b
    assert(c == Vector3.new(5, 7, 9))
    assert(c - b == a)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
