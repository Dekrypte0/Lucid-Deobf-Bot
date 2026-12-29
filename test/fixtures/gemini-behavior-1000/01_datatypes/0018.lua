local success = pcall(function()
    local a = UDim2.new(0.2, 2, 0.10, -2)
    assert(a.X.Scale == 0.2)
    assert(a.X.Offset == 2)
    assert(a.Y.Scale == 0.10)
    assert(a.Y.Offset == -2)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
