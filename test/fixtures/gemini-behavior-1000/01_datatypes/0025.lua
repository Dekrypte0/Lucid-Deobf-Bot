local success = pcall(function()
    local a = Vector2.new(3, 5)
    local b = Vector2.new(7, 9)
    local c = a + b
    assert(c == Vector2.new(10, 14))
    assert(c - a == b)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
