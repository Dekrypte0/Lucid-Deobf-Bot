local success = pcall(function()
    local x = Instance.new("IntValue")
    local seen = nil
    local c = x.Changed:Connect(function(v) seen = v end)
    x.Value = 9
    task.wait()
    assert(seen == 9)
    c:Disconnect()
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
