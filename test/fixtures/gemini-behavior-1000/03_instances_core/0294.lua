local success = pcall(function()
    local m = Instance.new("Model")
    local p = Instance.new("Part")
    p.Anchored = true
    p.Parent = m
    local target = CFrame.new(30, 15, -20)
    m:PivotTo(target)
    local got = m:GetPivot()
    assert((got.Position - target.Position).Magnitude < 1e-6)
    m:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
