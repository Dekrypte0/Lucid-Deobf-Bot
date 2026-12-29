local success = pcall(function()
    local r = Rect.new(8, 9, 28, 39)
    assert(r.Min == Vector2.new(8, 9))
    assert(r.Max == Vector2.new(28, 39))
    assert(r.Width == 20)
    assert(r.Height == 30)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
