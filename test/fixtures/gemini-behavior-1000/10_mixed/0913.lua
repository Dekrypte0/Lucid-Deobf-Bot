local success = pcall(function()
    local h = game:GetService("HttpService")
    local x = Instance.new("Part")
    x:SetAttribute("Index", 2)
    x:SetAttribute("Name", "mixed2")
    local payload = h:JSONEncode(x:GetAttributes())
    local data = h:JSONDecode(payload)
    assert(data.Index == 2)
    assert(data.Name == "mixed2")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
