local success = pcall(function()
    local r = Rect.new(10, 11, 30, 41)
    assert(r.Min == Vector2.new(10, 11))
    assert(r.Max == Vector2.new(30, 41))
    assert(r.Width == 20)
    assert(r.Height == 30)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
