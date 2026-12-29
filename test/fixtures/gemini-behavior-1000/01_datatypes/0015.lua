local success = pcall(function()
    local a = Vector2.new(2, 4)
    local b = Vector2.new(6, 8)
    local c = a + b
    assert(c == Vector2.new(8, 12))
    assert(c - a == b)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
