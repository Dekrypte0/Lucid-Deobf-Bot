local success = pcall(function()
    local x = Instance.new("UIPadding")
    x.PaddingLeft = UDim.new(0, 5)
    x.PaddingRight = UDim.new(0, 6)
    x.PaddingTop = UDim.new(0, 7)
    x.PaddingBottom = UDim.new(0, 8)
    assert(x.PaddingLeft.Offset == 5)
    assert(x.PaddingBottom.Offset == 8)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
