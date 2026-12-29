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
    caseProbe.Value = 276
    assert(caseProbe.Value == 276)
    caseProbe.Value += 1
    assert(caseProbe.Value == 277)
    caseProbe:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
