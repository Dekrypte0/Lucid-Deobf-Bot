local success = pcall(function()
    local a0 = Instance.new("Attachment")
    local a1 = Instance.new("Attachment")
    local x = Instance.new("Trail")
    x.Attachment0 = a0
    x.Attachment1 = a1
    x.Lifetime = 0.4
    x.MinLength = 0.20
    assert(x.Attachment0 == a0 and x.Attachment1 == a1)
    assert(math.abs(x.Lifetime - 0.4) < 1e-6)
    x:Destroy()
    a0:Destroy()
    a1:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
