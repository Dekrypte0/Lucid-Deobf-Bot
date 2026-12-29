local success = pcall(function()
    local x = Instance.new("UIGridLayout")
    x.CellSize = UDim2.new(0, 36, 0, 46)
    x.CellPadding = UDim2.new(0, 6, 0, 7)
    assert(x.CellSize.X.Offset == 36)
    assert(x.CellPadding.Y.Offset == 7)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
