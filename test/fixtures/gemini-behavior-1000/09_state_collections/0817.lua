local success = pcall(function()
    local x = Instance.new("Folder")
    x.Archivable = false
    local c = x:Clone()
    assert(c == nil)
    x.Archivable = true
    c = x:Clone()
    assert(c ~= nil)
    c:Destroy()
    x:Destroy()
    local caseProbe = Instance.new("IntValue")
    caseProbe.Value = 817
    assert(caseProbe.Value == 817)
    caseProbe.Value += 1
    assert(caseProbe.Value == 818)
    caseProbe:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
