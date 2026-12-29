local success = pcall(function()
    local e = Instance.new("BindableEvent")
    local got = nil
    local c = e.Event:Connect(function(a, b) got = a + b end)
    e:Fire(7, 10)
    task.wait()
    assert(got == 17)
    c:Disconnect()
    e:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
