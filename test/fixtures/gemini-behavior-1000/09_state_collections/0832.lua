local success = pcall(function()
    local root = Instance.new("Folder")
    local a = Instance.new("Folder")
    local b = Instance.new("Part")
    a.Parent = root
    b.Parent = a
    assert(root:FindFirstChildWhichIsA("Folder") == a)
    assert(root:FindFirstChild("Part", true) == b)
    root:Destroy()
    local caseProbe = Instance.new("IntValue")
    caseProbe.Value = 832
    assert(caseProbe.Value == 832)
    caseProbe.Value += 1
    assert(caseProbe.Value == 833)
    caseProbe:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
