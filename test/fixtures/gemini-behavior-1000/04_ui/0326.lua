local success = pcall(function()
    local x = Instance.new("UIPadding")
    x.PaddingLeft = UDim.new(0, 3)
    x.PaddingRight = UDim.new(0, 4)
    x.PaddingTop = UDim.new(0, 5)
    x.PaddingBottom = UDim.new(0, 6)
    assert(x.PaddingLeft.Offset == 3)
    assert(x.PaddingBottom.Offset == 6)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
