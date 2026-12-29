local success = pcall(function()
    local r = game:GetService("RunService")
    local seen = false
    local c = r.Heartbeat:Connect(function() seen = true end)
    task.wait()
    assert(seen)
    c:Disconnect()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
