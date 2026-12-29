local success = pcall(function()
    local h = game:GetService("HttpService")
    local x = Instance.new("Part")
    x:SetAttribute("Index", 6)
    x:SetAttribute("Name", "mixed6")
    local payload = h:JSONEncode(x:GetAttributes())
    local data = h:JSONDecode(payload)
    assert(data.Index == 6)
    assert(data.Name == "mixed6")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
