local success = pcall(function()
    local x = Instance.new("UICorner")
    x.CornerRadius = UDim.new(0, 6)
    assert(x.CornerRadius.Offset == 6)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
