local success = pcall(function()
    local x = Instance.new("UIGridLayout")
    x.CellSize = UDim2.new(0, 38, 0, 48)
    x.CellPadding = UDim2.new(0, 8, 0, 9)
    assert(x.CellSize.X.Offset == 38)
    assert(x.CellPadding.Y.Offset == 9)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
