local success = pcall(function()
    local x = Instance.new("UIGridLayout")
    x.CellSize = UDim2.new(0, 32, 0, 42)
    x.CellPadding = UDim2.new(0, 2, 0, 3)
    assert(x.CellSize.X.Offset == 32)
    assert(x.CellPadding.Y.Offset == 3)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
