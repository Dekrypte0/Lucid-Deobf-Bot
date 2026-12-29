local success = pcall(function()
    local x = Instance.new("ScrollingFrame")
    x.CanvasSize = UDim2.new(0, 50, 0, 80)
    x.CanvasPosition = Vector2.new(1, 2)
    x.ScrollBarThickness = 5
    assert(x.CanvasSize.Y.Offset == 80)
    assert(x.CanvasPosition == Vector2.new(1, 2))
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
