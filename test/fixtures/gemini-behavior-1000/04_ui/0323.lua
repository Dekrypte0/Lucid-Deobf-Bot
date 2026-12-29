local success = pcall(function()
    local x = Instance.new("ScrollingFrame")
    x.CanvasSize = UDim2.new(0, 150, 0, 240)
    x.CanvasPosition = Vector2.new(3, 6)
    x.ScrollBarThickness = 7
    assert(x.CanvasSize.Y.Offset == 240)
    assert(x.CanvasPosition == Vector2.new(3, 6))
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
