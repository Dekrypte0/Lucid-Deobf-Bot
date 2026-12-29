local success = pcall(function()
    local r = Rect.new(7, 8, 27, 38)
    assert(r.Min == Vector2.new(7, 8))
    assert(r.Max == Vector2.new(27, 38))
    assert(r.Width == 20)
    assert(r.Height == 30)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
