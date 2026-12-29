local success = pcall(function()
    local a = UDim2.new(1.0, 10, 0.50, -10)
    assert(a.X.Scale == 1.0)
    assert(a.X.Offset == 10)
    assert(a.Y.Scale == 0.50)
    assert(a.Y.Offset == -10)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
