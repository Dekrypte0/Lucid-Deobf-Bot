local success = pcall(function()
    local a0 = Instance.new("Attachment")
    local a1 = Instance.new("Attachment")
    local x = Instance.new("HingeConstraint")
    x.Attachment0 = a0
    x.Attachment1 = a1
    x.LimitsEnabled = true
    x.LowerAngle = -10
    x.UpperAngle = 30
    assert(x.LowerAngle == -10)
    assert(x.UpperAngle == 30)
    x:Destroy()
    a0:Destroy()
    a1:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
