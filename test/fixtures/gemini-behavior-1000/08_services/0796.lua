local success = pcall(function()
    local h = game:GetService("HttpService")
    local guid = h:GenerateGUID(false)
    assert(type(guid) == "string")
    assert(#guid == 36)
    assert(string.sub(guid, 9, 9) == "-")
    assert(string.sub(guid, 14, 14) == "-")
    local caseProbe = Instance.new("IntValue")
    caseProbe.Value = 796
    assert(caseProbe.Value == 796)
    caseProbe.Value += 1
    assert(caseProbe.Value == 797)
    caseProbe:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
