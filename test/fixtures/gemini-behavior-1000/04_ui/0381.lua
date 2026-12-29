local success = pcall(function()
    local x = Instance.new("Frame")
    x.Size = UDim2.new(0, 109, 0, 59)
    x.Position = UDim2.new(0.1, 9, 0.2, -9)
    x.BackgroundTransparency = 0.45
    assert(x.Size.X.Offset == 109)
    assert(x.Position.Y.Offset == -9)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
