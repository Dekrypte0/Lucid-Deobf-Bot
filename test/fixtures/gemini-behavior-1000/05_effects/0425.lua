local success = pcall(function()
    local a0 = Instance.new("Attachment")
    local a1 = Instance.new("Attachment")
    local x = Instance.new("Beam")
    x.Attachment0 = a0
    x.Attachment1 = a1
    x.Width0 = 0.3
    x.Width1 = 0.8
    x.Segments = 8
    assert(x.Width0 == 0.3)
    assert(x.Segments == 8)
    x:Destroy()
    a0:Destroy()
    a1:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
