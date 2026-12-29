local success = pcall(function()
    local x = Instance.new("UICorner")
    x.CornerRadius = UDim.new(0, 8)
    assert(x.CornerRadius.Offset == 8)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
