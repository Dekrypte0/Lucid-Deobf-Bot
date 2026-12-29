local success = pcall(function()
    local x = Instance.new("UIListLayout")
    x.Padding = UDim.new(0, 10)
    x.FillDirection = Enum.FillDirection.Horizontal
    x.HorizontalAlignment = Enum.HorizontalAlignment.Center
    assert(x.Padding.Offset == 10)
    assert(x.FillDirection == Enum.FillDirection.Horizontal)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
