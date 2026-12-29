local success = pcall(function()
    local a0 = Instance.new("Attachment")
    local a1 = Instance.new("Attachment")
    local x = Instance.new("HingeConstraint")
    x.Attachment0 = a0
    x.Attachment1 = a1
    x.LimitsEnabled = true
    x.LowerAngle = -1
    x.UpperAngle = 21
    assert(x.LowerAngle == -1)
    assert(x.UpperAngle == 21)
    x:Destroy()
    a0:Destroy()
    a1:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
