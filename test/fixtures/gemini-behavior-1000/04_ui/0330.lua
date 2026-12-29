local success = pcall(function()
    local x = Instance.new("UIGridLayout")
    x.CellSize = UDim2.new(0, 33, 0, 43)
    x.CellPadding = UDim2.new(0, 3, 0, 4)
    assert(x.CellSize.X.Offset == 33)
    assert(x.CellPadding.Y.Offset == 4)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
