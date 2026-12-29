local success = pcall(function()
    local a = UDim2.new(0.1, 1, 0.05, -1)
    assert(a.X.Scale == 0.1)
    assert(a.X.Offset == 1)
    assert(a.Y.Scale == 0.05)
    assert(a.Y.Offset == -1)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
