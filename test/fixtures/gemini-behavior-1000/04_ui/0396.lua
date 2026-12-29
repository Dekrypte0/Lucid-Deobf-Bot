local success = pcall(function()
    local x = Instance.new("UIPadding")
    x.PaddingLeft = UDim.new(0, 10)
    x.PaddingRight = UDim.new(0, 11)
    x.PaddingTop = UDim.new(0, 12)
    x.PaddingBottom = UDim.new(0, 13)
    assert(x.PaddingLeft.Offset == 10)
    assert(x.PaddingBottom.Offset == 13)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
