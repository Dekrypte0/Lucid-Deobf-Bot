local success = pcall(function()
    local x = Instance.new("UIListLayout")
    x.Padding = UDim.new(0, 6)
    x.FillDirection = Enum.FillDirection.Horizontal
    x.HorizontalAlignment = Enum.HorizontalAlignment.Center
    assert(x.Padding.Offset == 6)
    assert(x.FillDirection == Enum.FillDirection.Horizontal)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
