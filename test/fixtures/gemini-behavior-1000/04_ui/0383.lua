local success = pcall(function()
    local x = Instance.new("ScrollingFrame")
    x.CanvasSize = UDim2.new(0, 450, 0, 720)
    x.CanvasPosition = Vector2.new(9, 18)
    x.ScrollBarThickness = 13
    assert(x.CanvasSize.Y.Offset == 720)
    assert(x.CanvasPosition == Vector2.new(9, 18))
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
