local success = pcall(function()
    local x = Instance.new("Frame")
    x.Size = UDim2.new(0, 102, 0, 52)
    x.Position = UDim2.new(0.1, 2, 0.2, -2)
    x.BackgroundTransparency = 0.10
    assert(x.Size.X.Offset == 102)
    assert(x.Position.Y.Offset == -2)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
