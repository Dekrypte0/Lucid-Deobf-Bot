local success = pcall(function()
    local a = Vector2.new(5, 7)
    local b = Vector2.new(9, 11)
    local c = a + b
    assert(c == Vector2.new(14, 18))
    assert(c - a == b)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
