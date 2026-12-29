local success = pcall(function()
    local x = Instance.new("UIGridLayout")
    x.CellSize = UDim2.new(0, 37, 0, 47)
    x.CellPadding = UDim2.new(0, 7, 0, 8)
    assert(x.CellSize.X.Offset == 37)
    assert(x.CellPadding.Y.Offset == 8)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
