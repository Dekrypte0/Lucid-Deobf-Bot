local success = pcall(function()
    local x = Instance.new("Frame")
    x.Size = UDim2.new(0, 105, 0, 55)
    x.Position = UDim2.new(0.1, 5, 0.2, -5)
    x.BackgroundTransparency = 0.25
    assert(x.Size.X.Offset == 105)
    assert(x.Position.Y.Offset == -5)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
