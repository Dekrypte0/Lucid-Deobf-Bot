local success = pcall(function()
    local h = game:GetService("HttpService")
    local x = Instance.new("Part")
    x:SetAttribute("Index", 9)
    x:SetAttribute("Name", "mixed9")
    local payload = h:JSONEncode(x:GetAttributes())
    local data = h:JSONDecode(payload)
    assert(data.Index == 9)
    assert(data.Name == "mixed9")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
