local success = pcall(function()
    local r = game:GetService("RunService")
    local seen = false
    local c = r.Heartbeat:Connect(function() seen = true end)
    task.wait()
    assert(seen)
    c:Disconnect()
    local caseProbe = Instance.new("IntValue")
    caseProbe.Value = 728
    assert(caseProbe.Value == 728)
    caseProbe.Value += 1
    assert(caseProbe.Value == 729)
    caseProbe:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
