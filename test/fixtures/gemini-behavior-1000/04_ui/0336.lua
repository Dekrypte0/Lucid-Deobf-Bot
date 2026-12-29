local success = pcall(function()
    local x = Instance.new("UIPadding")
    x.PaddingLeft = UDim.new(0, 4)
    x.PaddingRight = UDim.new(0, 5)
    x.PaddingTop = UDim.new(0, 6)
    x.PaddingBottom = UDim.new(0, 7)
    assert(x.PaddingLeft.Offset == 4)
    assert(x.PaddingBottom.Offset == 7)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
