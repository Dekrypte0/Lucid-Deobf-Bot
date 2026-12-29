local success = pcall(function()
    local a0 = Instance.new("Attachment")
    local a1 = Instance.new("Attachment")
    local x = Instance.new("SpringConstraint")
    x.Attachment0 = a0
    x.Attachment1 = a1
    x.Stiffness = 110
    x.Damping = 2
    assert(x.Stiffness == 110)
    assert(x.Damping == 2)
    x:Destroy()
    a0:Destroy()
    a1:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
