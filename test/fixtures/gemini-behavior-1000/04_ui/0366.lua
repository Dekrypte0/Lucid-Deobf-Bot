local success = pcall(function()
    local x = Instance.new("UIPadding")
    x.PaddingLeft = UDim.new(0, 7)
    x.PaddingRight = UDim.new(0, 8)
    x.PaddingTop = UDim.new(0, 9)
    x.PaddingBottom = UDim.new(0, 10)
    assert(x.PaddingLeft.Offset == 7)
    assert(x.PaddingBottom.Offset == 10)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
