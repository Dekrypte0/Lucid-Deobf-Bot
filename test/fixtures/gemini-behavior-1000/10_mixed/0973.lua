local success = pcall(function()
    local h = game:GetService("HttpService")
    local x = Instance.new("Part")
    x:SetAttribute("Index", 8)
    x:SetAttribute("Name", "mixed8")
    local payload = h:JSONEncode(x:GetAttributes())
    local data = h:JSONDecode(payload)
    assert(data.Index == 8)
    assert(data.Name == "mixed8")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
