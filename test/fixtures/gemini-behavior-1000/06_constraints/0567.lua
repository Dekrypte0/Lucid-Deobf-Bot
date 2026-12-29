local success = pcall(function()
    local a0 = Instance.new("Attachment")
    local a1 = Instance.new("Attachment")
    local x = Instance.new("AlignPosition")
    x.Attachment0 = a0
    x.Attachment1 = a1
    x.MaxForce = 1700
    x.Responsiveness = 17
    assert(x.MaxForce == 1700)
    assert(x.Responsiveness == 17)
    x:Destroy()
    a0:Destroy()
    a1:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
