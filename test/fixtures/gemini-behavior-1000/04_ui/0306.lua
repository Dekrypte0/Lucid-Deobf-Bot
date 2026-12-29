local success = pcall(function()
    local x = Instance.new("UIPadding")
    x.PaddingLeft = UDim.new(0, 1)
    x.PaddingRight = UDim.new(0, 2)
    x.PaddingTop = UDim.new(0, 3)
    x.PaddingBottom = UDim.new(0, 4)
    assert(x.PaddingLeft.Offset == 1)
    assert(x.PaddingBottom.Offset == 4)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
