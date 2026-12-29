local success = pcall(function()
    local r = Rect.new(1, 2, 21, 32)
    assert(r.Min == Vector2.new(1, 2))
    assert(r.Max == Vector2.new(21, 32))
    assert(r.Width == 20)
    assert(r.Height == 30)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
