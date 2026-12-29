local success = pcall(function()
    local a0 = Instance.new("Attachment")
    local a1 = Instance.new("Attachment")
    local x = Instance.new("AngularVelocity")
    x.Attachment0 = a0
    x.AngularVelocity = Vector3.new(5, -5, 2.5)
    x.MaxTorque = 105
    assert(x.AngularVelocity == Vector3.new(5, -5, 2.5))
    assert(x.MaxTorque == 105)
    x:Destroy()
    a0:Destroy()
    a1:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
