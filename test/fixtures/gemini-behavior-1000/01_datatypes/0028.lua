local success = pcall(function()
    local a = UDim2.new(0.3, 3, 0.15, -3)
    assert(a.X.Scale == 0.3)
    assert(a.X.Offset == 3)
    assert(a.Y.Scale == 0.15)
    assert(a.Y.Offset == -3)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
