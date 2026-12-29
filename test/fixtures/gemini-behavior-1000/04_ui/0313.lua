local success = pcall(function()
    local x = Instance.new("ScrollingFrame")
    x.CanvasSize = UDim2.new(0, 100, 0, 160)
    x.CanvasPosition = Vector2.new(2, 4)
    x.ScrollBarThickness = 6
    assert(x.CanvasSize.Y.Offset == 160)
    assert(x.CanvasPosition == Vector2.new(2, 4))
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
