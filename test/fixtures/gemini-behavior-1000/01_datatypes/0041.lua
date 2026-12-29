local success = pcall(function()
    local a = Vector3.new(5, 6, 7)
    local b = Vector3.new(8, 9, 10)
    local c = a + b
    assert(c == Vector3.new(13, 15, 17))
    assert(c - b == a)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
