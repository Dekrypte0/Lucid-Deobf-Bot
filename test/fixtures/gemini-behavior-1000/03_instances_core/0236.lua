local success = pcall(function()
    local o = Instance.new("ObjectValue")
    local p = Instance.new("Part")
    o.Value = p
    assert(o.Value == p)
    o.Value = nil
    assert(o.Value == nil)
    o:Destroy()
    p:Destroy()
    local caseProbe = Instance.new("IntValue")
    caseProbe.Value = 236
    assert(caseProbe.Value == 236)
    caseProbe.Value += 1
    assert(caseProbe.Value == 237)
    caseProbe:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
