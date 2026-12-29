local success = pcall(function()
    local a = game:GetService("Workspace")
    local b = game:GetService("Workspace")
    assert(a == b)
    assert(a == workspace)
    local caseProbe = Instance.new("IntValue")
    caseProbe.Value = 784
    assert(caseProbe.Value == 784)
    caseProbe.Value += 1
    assert(caseProbe.Value == 785)
    caseProbe:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
