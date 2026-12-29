local success = pcall(function()
    local x = Instance.new("Folder")
    local p = Instance.new("Part")
    p.Parent = x
    local seen = false
    local c = x.ChildRemoved:Connect(function(child) if child == p then seen = true end end)
    p.Parent = nil
    task.wait()
    assert(seen)
    c:Disconnect()
    p:Destroy()
    x:Destroy()
    local caseProbe = Instance.new("IntValue")
    caseProbe.Value = 617
    assert(caseProbe.Value == 617)
    caseProbe.Value += 1
    assert(caseProbe.Value == 618)
    caseProbe:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
