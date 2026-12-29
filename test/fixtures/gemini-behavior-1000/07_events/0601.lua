local success = pcall(function()
    local e = Instance.new("BindableEvent")
    local got = nil
    local c = e.Event:Connect(function(a, b) got = a + b end)
    e:Fire(1, 4)
    task.wait()
    assert(got == 5)
    c:Disconnect()
    e:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
