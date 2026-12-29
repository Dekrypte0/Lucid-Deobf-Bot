local success = pcall(function()
    local x = Instance.new("UIAspectRatioConstraint")
    x.AspectRatio = 2.2
    x.DominantAxis = Enum.DominantAxis.Width
    assert(math.abs(x.AspectRatio - 2.2) < 1e-9)
    assert(x.DominantAxis == Enum.DominantAxis.Width)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
