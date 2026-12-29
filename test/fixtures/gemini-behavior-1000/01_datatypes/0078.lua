local success = pcall(function()
    local a = UDim2.new(0.8, 8, 0.40, -8)
    assert(a.X.Scale == 0.8)
    assert(a.X.Offset == 8)
    assert(a.Y.Scale == 0.40)
    assert(a.Y.Offset == -8)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
