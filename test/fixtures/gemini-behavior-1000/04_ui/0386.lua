local success = pcall(function()
    local x = Instance.new("UIPadding")
    x.PaddingLeft = UDim.new(0, 9)
    x.PaddingRight = UDim.new(0, 10)
    x.PaddingTop = UDim.new(0, 11)
    x.PaddingBottom = UDim.new(0, 12)
    assert(x.PaddingLeft.Offset == 9)
    assert(x.PaddingBottom.Offset == 12)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
