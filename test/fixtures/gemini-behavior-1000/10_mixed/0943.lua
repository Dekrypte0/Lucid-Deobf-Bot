local success = pcall(function()
    local h = game:GetService("HttpService")
    local x = Instance.new("Part")
    x:SetAttribute("Index", 5)
    x:SetAttribute("Name", "mixed5")
    local payload = h:JSONEncode(x:GetAttributes())
    local data = h:JSONDecode(payload)
    assert(data.Index == 5)
    assert(data.Name == "mixed5")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
