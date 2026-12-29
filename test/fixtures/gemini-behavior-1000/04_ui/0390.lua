local success = pcall(function()
    local x = Instance.new("UIGridLayout")
    x.CellSize = UDim2.new(0, 39, 0, 49)
    x.CellPadding = UDim2.new(0, 9, 0, 10)
    assert(x.CellSize.X.Offset == 39)
    assert(x.CellPadding.Y.Offset == 10)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
