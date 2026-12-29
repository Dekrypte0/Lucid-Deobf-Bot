local success = pcall(function()
    local x = Instance.new("ScrollingFrame")
    x.CanvasSize = UDim2.new(0, 350, 0, 560)
    x.CanvasPosition = Vector2.new(7, 14)
    x.ScrollBarThickness = 11
    assert(x.CanvasSize.Y.Offset == 560)
    assert(x.CanvasPosition == Vector2.new(7, 14))
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
