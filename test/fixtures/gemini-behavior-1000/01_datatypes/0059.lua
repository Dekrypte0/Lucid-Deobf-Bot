local success = pcall(function()
    local r = Rect.new(6, 7, 26, 37)
    assert(r.Min == Vector2.new(6, 7))
    assert(r.Max == Vector2.new(26, 37))
    assert(r.Width == 20)
    assert(r.Height == 30)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
