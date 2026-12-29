local success = pcall(function()
    local h = game:GetService("HttpService")
    local x = Instance.new("Part")
    x:SetAttribute("Index", 10)
    x:SetAttribute("Name", "mixed10")
    local payload = h:JSONEncode(x:GetAttributes())
    local data = h:JSONDecode(payload)
    assert(data.Index == 10)
    assert(data.Name == "mixed10")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
