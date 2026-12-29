local success = pcall(function()
    local x = Instance.new("ScrollingFrame")
    x.CanvasSize = UDim2.new(0, 200, 0, 320)
    x.CanvasPosition = Vector2.new(4, 8)
    x.ScrollBarThickness = 8
    assert(x.CanvasSize.Y.Offset == 320)
    assert(x.CanvasPosition == Vector2.new(4, 8))
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
