local success = pcall(function()
    local x = Instance.new("UIPadding")
    x.PaddingLeft = UDim.new(0, 6)
    x.PaddingRight = UDim.new(0, 7)
    x.PaddingTop = UDim.new(0, 8)
    x.PaddingBottom = UDim.new(0, 9)
    assert(x.PaddingLeft.Offset == 6)
    assert(x.PaddingBottom.Offset == 9)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
