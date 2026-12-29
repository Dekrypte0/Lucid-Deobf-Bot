local success = pcall(function()
    local a0 = Instance.new("Attachment")
    local a1 = Instance.new("Attachment")
    local x = Instance.new("BallSocketConstraint")
    x.Attachment0 = a0
    x.Attachment1 = a1
    x.LimitsEnabled = true
    x.UpperAngle = 25
    assert(x.Attachment0 == a0 and x.Attachment1 == a1)
    assert(x.UpperAngle == 25)
    x:Destroy()
    a0:Destroy()
    a1:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
