local success = pcall(function()
    local x = Instance.new("UIPadding")
    x.PaddingLeft = UDim.new(0, 2)
    x.PaddingRight = UDim.new(0, 3)
    x.PaddingTop = UDim.new(0, 4)
    x.PaddingBottom = UDim.new(0, 5)
    assert(x.PaddingLeft.Offset == 2)
    assert(x.PaddingBottom.Offset == 5)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
