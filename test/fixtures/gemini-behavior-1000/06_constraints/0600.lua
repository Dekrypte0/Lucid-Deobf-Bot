local success = pcall(function()
    local a0 = Instance.new("Attachment")
    local a1 = Instance.new("Attachment")
    local x = Instance.new("AngularVelocity")
    x.Attachment0 = a0
    x.AngularVelocity = Vector3.new(10, -10, 5.0)
    x.MaxTorque = 110
    assert(x.AngularVelocity == Vector3.new(10, -10, 5.0))
    assert(x.MaxTorque == 110)
    x:Destroy()
    a0:Destroy()
    a1:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
