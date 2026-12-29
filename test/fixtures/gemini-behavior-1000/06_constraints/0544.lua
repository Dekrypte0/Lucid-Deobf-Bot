local success = pcall(function()
    local a0 = Instance.new("Attachment")
    local a1 = Instance.new("Attachment")
    local x = Instance.new("RopeConstraint")
    x.Attachment0 = a0
    x.Attachment1 = a1
    x.Length = 10
    x.Thickness = 0.10
    assert(x.Length == 10)
    assert(math.abs(x.Thickness - 0.10) < 1e-6)
    x:Destroy()
    a0:Destroy()
    a1:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
