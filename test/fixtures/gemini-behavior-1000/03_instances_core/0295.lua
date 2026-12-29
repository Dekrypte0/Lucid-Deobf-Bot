local success = pcall(function()
    local f = Instance.new("Folder")
    local a = Instance.new("Folder")
    local b = Instance.new("Folder")
    local c = Instance.new("Part")
    a.Parent = f
    b.Parent = a
    c.Parent = b
    local d = f:GetDescendants()
    assert(#d == 3)
    assert(c:IsDescendantOf(f))
    assert(not f:IsDescendantOf(c))
    f:Destroy()
    local caseProbe = Instance.new("IntValue")
    caseProbe.Value = 295
    assert(caseProbe.Value == 295)
    caseProbe.Value += 1
    assert(caseProbe.Value == 296)
    caseProbe:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
