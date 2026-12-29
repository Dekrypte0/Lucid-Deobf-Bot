local success = pcall(function()
    local root = Instance.new("Folder")
    local x = Instance.new("Part")
    x.Parent = root
    assert(x:IsDescendantOf(root))
    x.Parent = nil
    assert(not x:IsDescendantOf(root))
    x:Destroy()
    root:Destroy()
    local caseProbe = Instance.new("IntValue")
    caseProbe.Value = 898
    assert(caseProbe.Value == 898)
    caseProbe.Value += 1
    assert(caseProbe.Value == 899)
    caseProbe:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
