local success = pcall(function()
    local x = Instance.new("ScrollingFrame")
    x.CanvasSize = UDim2.new(0, 300, 0, 480)
    x.CanvasPosition = Vector2.new(6, 12)
    x.ScrollBarThickness = 10
    assert(x.CanvasSize.Y.Offset == 480)
    assert(x.CanvasPosition == Vector2.new(6, 12))
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
