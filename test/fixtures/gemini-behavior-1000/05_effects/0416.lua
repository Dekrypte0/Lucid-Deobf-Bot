local success = pcall(function()
    local x = Instance.new("Highlight")
    x.FillTransparency = 0.10
    x.OutlineTransparency = 0.08
    x.DepthMode = Enum.HighlightDepthMode.AlwaysOnTop
    assert(x.DepthMode == Enum.HighlightDepthMode.AlwaysOnTop)
    assert(math.abs(x.FillTransparency - 0.10) < 1e-6)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
