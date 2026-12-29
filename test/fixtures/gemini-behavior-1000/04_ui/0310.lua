local success = pcall(function()
    local x = Instance.new("UIGridLayout")
    x.CellSize = UDim2.new(0, 31, 0, 41)
    x.CellPadding = UDim2.new(0, 1, 0, 2)
    assert(x.CellSize.X.Offset == 31)
    assert(x.CellPadding.Y.Offset == 2)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
