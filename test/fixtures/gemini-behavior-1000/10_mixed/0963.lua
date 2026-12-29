local success = pcall(function()
    local h = game:GetService("HttpService")
    local x = Instance.new("Part")
    x:SetAttribute("Index", 7)
    x:SetAttribute("Name", "mixed7")
    local payload = h:JSONEncode(x:GetAttributes())
    local data = h:JSONDecode(payload)
    assert(data.Index == 7)
    assert(data.Name == "mixed7")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
