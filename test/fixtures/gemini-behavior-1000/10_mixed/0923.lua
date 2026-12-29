local success = pcall(function()
    local h = game:GetService("HttpService")
    local x = Instance.new("Part")
    x:SetAttribute("Index", 3)
    x:SetAttribute("Name", "mixed3")
    local payload = h:JSONEncode(x:GetAttributes())
    local data = h:JSONDecode(payload)
    assert(data.Index == 3)
    assert(data.Name == "mixed3")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
