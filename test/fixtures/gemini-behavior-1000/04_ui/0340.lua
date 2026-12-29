local success = pcall(function()
    local x = Instance.new("UIGridLayout")
    x.CellSize = UDim2.new(0, 34, 0, 44)
    x.CellPadding = UDim2.new(0, 4, 0, 5)
    assert(x.CellSize.X.Offset == 34)
    assert(x.CellPadding.Y.Offset == 5)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
