local success = pcall(function()
    local r = Rect.new(2, 3, 22, 33)
    assert(r.Min == Vector2.new(2, 3))
    assert(r.Max == Vector2.new(22, 33))
    assert(r.Width == 20)
    assert(r.Height == 30)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
