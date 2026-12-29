local success = pcall(function()
    local a = Vector2.new(4, 6)
    local b = Vector2.new(8, 10)
    local c = a + b
    assert(c == Vector2.new(12, 16))
    assert(c - a == b)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
