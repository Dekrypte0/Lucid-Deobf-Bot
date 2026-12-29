local success = pcall(function()
    local a0 = Instance.new("Attachment")
    local a1 = Instance.new("Attachment")
    local beam = Instance.new("Beam")
    beam.Attachment0 = a0
    beam.Attachment1 = a1
    beam.Width0 = 0.2
    beam.Width1 = 1.2
    local clone = beam:Clone()
    assert(clone.Attachment0 == a0)
    assert(clone.Attachment1 == a1)
    assert(clone.Width1 == beam.Width1)
    clone:Destroy()
    beam:Destroy()
    a0:Destroy()
    a1:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
