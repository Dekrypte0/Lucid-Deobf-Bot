local success = pcall(function()
    local r = Rect.new(9, 10, 29, 40)
    assert(r.Min == Vector2.new(9, 10))
    assert(r.Max == Vector2.new(29, 40))
    assert(r.Width == 20)
    assert(r.Height == 30)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
