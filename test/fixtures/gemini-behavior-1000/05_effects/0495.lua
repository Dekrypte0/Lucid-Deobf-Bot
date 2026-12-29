local success = pcall(function()
    local a0 = Instance.new("Attachment")
    local a1 = Instance.new("Attachment")
    local x = Instance.new("Beam")
    x.Attachment0 = a0
    x.Attachment1 = a1
    x.Width0 = 1.0
    x.Width1 = 1.5
    x.Segments = 15
    assert(x.Width0 == 1.0)
    assert(x.Segments == 15)
    x:Destroy()
    a0:Destroy()
    a1:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
