local success = pcall(function()
    local x = Instance.new("ScrollingFrame")
    x.CanvasSize = UDim2.new(0, 500, 0, 800)
    x.CanvasPosition = Vector2.new(10, 20)
    x.ScrollBarThickness = 14
    assert(x.CanvasSize.Y.Offset == 800)
    assert(x.CanvasPosition == Vector2.new(10, 20))
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
