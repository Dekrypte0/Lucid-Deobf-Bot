local success = pcall(function()
    local x = Instance.new("Frame")
    x.Size = UDim2.new(0, 104, 0, 54)
    x.Position = UDim2.new(0.1, 4, 0.2, -4)
    x.BackgroundTransparency = 0.20
    assert(x.Size.X.Offset == 104)
    assert(x.Position.Y.Offset == -4)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
