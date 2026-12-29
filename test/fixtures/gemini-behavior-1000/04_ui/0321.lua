local success = pcall(function()
    local x = Instance.new("Frame")
    x.Size = UDim2.new(0, 103, 0, 53)
    x.Position = UDim2.new(0.1, 3, 0.2, -3)
    x.BackgroundTransparency = 0.15
    assert(x.Size.X.Offset == 103)
    assert(x.Position.Y.Offset == -3)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
