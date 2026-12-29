local success = pcall(function()
    local r = Rect.new(4, 5, 24, 35)
    assert(r.Min == Vector2.new(4, 5))
    assert(r.Max == Vector2.new(24, 35))
    assert(r.Width == 20)
    assert(r.Height == 30)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
