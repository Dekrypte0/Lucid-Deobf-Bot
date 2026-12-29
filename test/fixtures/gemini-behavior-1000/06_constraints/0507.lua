local success = pcall(function()
    local a0 = Instance.new("Attachment")
    local a1 = Instance.new("Attachment")
    local x = Instance.new("AlignPosition")
    x.Attachment0 = a0
    x.Attachment1 = a1
    x.MaxForce = 1100
    x.Responsiveness = 11
    assert(x.MaxForce == 1100)
    assert(x.Responsiveness == 11)
    x:Destroy()
    a0:Destroy()
    a1:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
