local success = pcall(function()
    local a = UDim2.new(0.5, 5, 0.25, -5)
    assert(a.X.Scale == 0.5)
    assert(a.X.Offset == 5)
    assert(a.Y.Scale == 0.25)
    assert(a.Y.Offset == -5)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
