local success = pcall(function()
    local x = Instance.new("Folder")
    local seen = nil
    local c = x.ChildAdded:Connect(function(child) seen = child end)
    local p = Instance.new("Part")
    p.Parent = x
    task.wait()
    assert(seen == p)
    c:Disconnect()
    x:Destroy()
    local caseProbe = Instance.new("IntValue")
    caseProbe.Value = 656
    assert(caseProbe.Value == 656)
    caseProbe.Value += 1
    assert(caseProbe.Value == 657)
    caseProbe:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
