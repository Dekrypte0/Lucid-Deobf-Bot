local success = pcall(function()
    local x = Instance.new("Frame")
    x.Size = UDim2.new(0, 110, 0, 60)
    x.Position = UDim2.new(0.1, 10, 0.2, -10)
    x.BackgroundTransparency = 0.50
    assert(x.Size.X.Offset == 110)
    assert(x.Position.Y.Offset == -10)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
