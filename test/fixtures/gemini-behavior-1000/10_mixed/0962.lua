local success = pcall(function()
    local root = Instance.new("Folder")
    local event = Instance.new("BindableEvent")
    local count = 0
    local c = event.Event:Connect(function(x) count += x end)
    for i = 1, 3 do
        local p = Instance.new("Part")
        p.Name = "P" .. i
        p.Parent = root
        event:Fire(i)
    end
    task.wait()
    assert(#root:GetChildren() == 3)
    assert(count == 6)
    c:Disconnect()
    event:Destroy()
    root:Destroy()
    local caseProbe = Instance.new("IntValue")
    caseProbe.Value = 962
    assert(caseProbe.Value == 962)
    caseProbe.Value += 1
    assert(caseProbe.Value == 963)
    caseProbe:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
