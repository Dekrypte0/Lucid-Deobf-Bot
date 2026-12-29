local success = pcall(function()
    local root = Instance.new("Folder")
    local names = {}
    for i = 1, 4 do
        local x = Instance.new("Folder")
        x.Name = "Node" .. i
        x.Parent = root
    end
    for _, x in ipairs(root:GetChildren()) do names[x.Name] = true end
    assert(names.Node1 and names.Node2 and names.Node3 and names.Node4)
    root:Destroy()
    local caseProbe = Instance.new("IntValue")
    caseProbe.Value = 860
    assert(caseProbe.Value == 860)
    caseProbe.Value += 1
    assert(caseProbe.Value == 861)
    caseProbe:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
