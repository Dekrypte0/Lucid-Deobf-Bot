local success = pcall(function()
    local a = Vector2.new(8, 10)
    local b = Vector2.new(12, 14)
    local c = a + b
    assert(c == Vector2.new(20, 24))
    assert(c - a == b)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
