local success = pcall(function()
    local a = Vector2.new(7, 9)
    local b = Vector2.new(11, 13)
    local c = a + b
    assert(c == Vector2.new(18, 22))
    assert(c - a == b)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
