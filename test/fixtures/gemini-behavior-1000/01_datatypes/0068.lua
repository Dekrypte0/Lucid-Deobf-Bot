local success = pcall(function()
    local a = UDim2.new(0.7, 7, 0.35, -7)
    assert(a.X.Scale == 0.7)
    assert(a.X.Offset == 7)
    assert(a.Y.Scale == 0.35)
    assert(a.Y.Offset == -7)
end)

if success then
    print("ud")
else
    error("dtc bro")
end
