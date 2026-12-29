local success = pcall(function()
    local a = Vector2.new(10, 12)
    local b = Vector2.new(14, 16)
    local c = a + b
    assert(c == Vector2.new(24, 28))
    assert(c - a == b)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
