local success = pcall(function()
    local a0 = Instance.new("Attachment")
    local a1 = Instance.new("Attachment")
    local x = Instance.new("SpringConstraint")
    x.Attachment0 = a0
    x.Attachment1 = a1
    x.Stiffness = 190
    x.Damping = 10
    assert(x.Stiffness == 190)
    assert(x.Damping == 10)
    x:Destroy()
    a0:Destroy()
    a1:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
