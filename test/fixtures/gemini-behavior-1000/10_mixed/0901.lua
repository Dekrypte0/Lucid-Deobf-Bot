local success = pcall(function()
    local m = Instance.new("Model")
    local p = Instance.new("Part")
    p.Anchored = true
    p.Size = Vector3.new(2, 3, 4)
    p.Parent = m
    m.PrimaryPart = p
    local target = CFrame.new(2, 11, -1)
    m:PivotTo(target)
    assert((m:GetPivot().Position - target.Position).Magnitude < 1e-6)
    local c = m:Clone()
    assert(c.PrimaryPart ~= nil)
    assert(c.PrimaryPart.Size == p.Size)
    c:Destroy()
    m:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
