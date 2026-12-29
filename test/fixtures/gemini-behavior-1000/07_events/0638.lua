local success = pcall(function()
    local e = Instance.new("BindableEvent")
    local count = 0
    local c = e.Event:Connect(function() count += 1 end)
    e:Fire()
    e:Fire()
    e:Fire()
    task.wait()
    assert(count == 3)
    c:Disconnect()
    e:Fire()
    task.wait()
    assert(count == 3)
    e:Destroy()
    local caseProbe = Instance.new("IntValue")
    caseProbe.Value = 638
    assert(caseProbe.Value == 638)
    caseProbe.Value += 1
    assert(caseProbe.Value == 639)
    caseProbe:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
