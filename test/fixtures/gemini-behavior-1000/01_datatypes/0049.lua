local success = pcall(function()
    local r = Rect.new(5, 6, 25, 36)
    assert(r.Min == Vector2.new(5, 6))
    assert(r.Max == Vector2.new(25, 36))
    assert(r.Width == 20)
    assert(r.Height == 30)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
