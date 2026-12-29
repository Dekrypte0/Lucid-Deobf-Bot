local success = pcall(function()
    local x = Instance.new("Frame")
    x.Size = UDim2.new(0, 106, 0, 56)
    x.Position = UDim2.new(0.1, 6, 0.2, -6)
    x.BackgroundTransparency = 0.30
    assert(x.Size.X.Offset == 106)
    assert(x.Position.Y.Offset == -6)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
