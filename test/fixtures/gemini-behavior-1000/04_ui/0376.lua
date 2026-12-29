local success = pcall(function()
    local x = Instance.new("UIPadding")
    x.PaddingLeft = UDim.new(0, 8)
    x.PaddingRight = UDim.new(0, 9)
    x.PaddingTop = UDim.new(0, 10)
    x.PaddingBottom = UDim.new(0, 11)
    assert(x.PaddingLeft.Offset == 8)
    assert(x.PaddingBottom.Offset == 11)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
