local success = pcall(function()
    local x = Instance.new("UIGridLayout")
    x.CellSize = UDim2.new(0, 40, 0, 50)
    x.CellPadding = UDim2.new(0, 10, 0, 11)
    assert(x.CellSize.X.Offset == 40)
    assert(x.CellPadding.Y.Offset == 11)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
