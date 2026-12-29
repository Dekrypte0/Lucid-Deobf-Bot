local success = pcall(function()
    local x = Instance.new("ScrollingFrame")
    x.CanvasSize = UDim2.new(0, 250, 0, 400)
    x.CanvasPosition = Vector2.new(5, 10)
    x.ScrollBarThickness = 9
    assert(x.CanvasSize.Y.Offset == 400)
    assert(x.CanvasPosition == Vector2.new(5, 10))
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
