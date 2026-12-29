local success = pcall(function()
    local x = Instance.new("Frame")
    x.Size = UDim2.new(0, 101, 0, 51)
    x.Position = UDim2.new(0.1, 1, 0.2, -1)
    x.BackgroundTransparency = 0.05
    assert(x.Size.X.Offset == 101)
    assert(x.Position.Y.Offset == -1)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
