local success = pcall(function()
    local h = game:GetService("HttpService")
    local x = Instance.new("Part")
    x:SetAttribute("Index", 1)
    x:SetAttribute("Name", "mixed1")
    local payload = h:JSONEncode(x:GetAttributes())
    local data = h:JSONDecode(payload)
    assert(data.Index == 1)
    assert(data.Name == "mixed1")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
