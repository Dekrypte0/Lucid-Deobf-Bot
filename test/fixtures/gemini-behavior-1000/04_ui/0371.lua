local success = pcall(function()
    local x = Instance.new("Frame")
    x.Size = UDim2.new(0, 108, 0, 58)
    x.Position = UDim2.new(0.1, 8, 0.2, -8)
    x.BackgroundTransparency = 0.40
    assert(x.Size.X.Offset == 108)
    assert(x.Position.Y.Offset == -8)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
