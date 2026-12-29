local success = pcall(function()
    local a = UDim2.new(0.6, 6, 0.30, -6)
    assert(a.X.Scale == 0.6)
    assert(a.X.Offset == 6)
    assert(a.Y.Scale == 0.30)
    assert(a.Y.Offset == -6)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
