local success = pcall(function()
    local a = game:GetService("Workspace")
    local b = game:GetService("Workspace")
    assert(a == b)
    assert(a == workspace)
    local caseProbe = Instance.new("IntValue")
    caseProbe.Value = 734
    assert(caseProbe.Value == 734)
    caseProbe.Value += 1
    assert(caseProbe.Value == 735)
    caseProbe:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
