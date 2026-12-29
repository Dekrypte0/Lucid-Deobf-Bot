local success = pcall(function()
    local x = Instance.new("ScrollingFrame")
    x.CanvasSize = UDim2.new(0, 400, 0, 640)
    x.CanvasPosition = Vector2.new(8, 16)
    x.ScrollBarThickness = 12
    assert(x.CanvasSize.Y.Offset == 640)
    assert(x.CanvasPosition == Vector2.new(8, 16))
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
