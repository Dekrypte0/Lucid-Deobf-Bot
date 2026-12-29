local success = pcall(function()
    local h = game:GetService("HttpService")
    local x = Instance.new("Part")
    x:SetAttribute("Index", 4)
    x:SetAttribute("Name", "mixed4")
    local payload = h:JSONEncode(x:GetAttributes())
    local data = h:JSONDecode(payload)
    assert(data.Index == 4)
    assert(data.Name == "mixed4")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
