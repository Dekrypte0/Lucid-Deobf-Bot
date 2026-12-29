local success = pcall(function()
    local a = Vector3.new(8, 9, 10)
    local b = Vector3.new(11, 12, 13)
    local c = a + b
    assert(c == Vector3.new(19, 21, 23))
    assert(c - b == a)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
