local success = pcall(function()
    local a0 = Instance.new("Attachment")
    local a1 = Instance.new("Attachment")
    local x = Instance.new("VectorForce")
    x.Attachment0 = a0
    x.Force = Vector3.new(10, 20, 30)
    x.ApplyAtCenterOfMass = true
    assert(x.Attachment0 == a0)
    assert(x.Force == Vector3.new(10, 20, 30))
    assert(x.ApplyAtCenterOfMass == true)
    x:Destroy()
    a0:Destroy()
    a1:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
