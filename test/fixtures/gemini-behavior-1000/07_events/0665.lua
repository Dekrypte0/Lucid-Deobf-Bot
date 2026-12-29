local success = pcall(function()
    local p = Instance.new("Folder")
    local x = Instance.new("Part")
    local seen = false
    local c = x.AncestryChanged:Connect(function(_, parent) if parent == p then seen = true end end)
    x.Parent = p
    task.wait()
    assert(seen)
    c:Disconnect()
    p:Destroy()
    local caseProbe = Instance.new("IntValue")
    caseProbe.Value = 665
    assert(caseProbe.Value == 665)
    caseProbe.Value += 1
    assert(caseProbe.Value == 666)
    caseProbe:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
