local success = pcall(function()
    local a = UDim2.new(0.9, 9, 0.45, -9)
    assert(a.X.Scale == 0.9)
    assert(a.X.Offset == 9)
    assert(a.Y.Scale == 0.45)
    assert(a.Y.Offset == -9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
