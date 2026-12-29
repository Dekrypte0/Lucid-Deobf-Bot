local success = pcall(function()
    local x = Instance.new("UIGridLayout")
    x.CellSize = UDim2.new(0, 35, 0, 45)
    x.CellPadding = UDim2.new(0, 5, 0, 6)
    assert(x.CellSize.X.Offset == 35)
    assert(x.CellPadding.Y.Offset == 6)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
