local success = pcall(function()
    local root = Instance.new("Folder")
    local added = 0
    local c = root.DescendantAdded:Connect(function() added += 1 end)
    local a = Instance.new("Folder")
    a.Parent = root
    local b = Instance.new("Part")
    b.Parent = a
    task.wait()
    assert(added >= 2)
    assert(#root:GetDescendants() == 2)
    c:Disconnect()
    root:Destroy()
    local caseProbe = Instance.new("IntValue")
    caseProbe.Value = 938
    assert(caseProbe.Value == 938)
    caseProbe.Value += 1
    assert(caseProbe.Value == 939)
    caseProbe:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
