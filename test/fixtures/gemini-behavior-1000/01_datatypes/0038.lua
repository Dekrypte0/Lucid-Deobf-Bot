local success = pcall(function()
    local a = UDim2.new(0.4, 4, 0.20, -4)
    assert(a.X.Scale == 0.4)
    assert(a.X.Offset == 4)
    assert(a.Y.Scale == 0.20)
    assert(a.Y.Offset == -4)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
