local success = pcall(function()
    local r = Rect.new(3, 4, 23, 34)
    assert(r.Min == Vector2.new(3, 4))
    assert(r.Max == Vector2.new(23, 34))
    assert(r.Width == 20)
    assert(r.Height == 30)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
