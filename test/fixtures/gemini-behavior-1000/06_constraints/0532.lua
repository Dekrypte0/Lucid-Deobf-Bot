local success = pcall(function()
    local a0 = Instance.new("Attachment")
    local a1 = Instance.new("Attachment")
    local x = Instance.new("HingeConstraint")
    x.Attachment0 = a0
    x.Attachment1 = a1
    x.LimitsEnabled = true
    x.LowerAngle = -4
    x.UpperAngle = 24
    assert(x.LowerAngle == -4)
    assert(x.UpperAngle == 24)
    x:Destroy()
    a0:Destroy()
    a1:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
