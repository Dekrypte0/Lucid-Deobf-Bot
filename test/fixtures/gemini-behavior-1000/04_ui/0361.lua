local success = pcall(function()
    local x = Instance.new("Frame")
    x.Size = UDim2.new(0, 107, 0, 57)
    x.Position = UDim2.new(0.1, 7, 0.2, -7)
    x.BackgroundTransparency = 0.35
    assert(x.Size.X.Offset == 107)
    assert(x.Position.Y.Offset == -7)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
