local success = pcall(function()
    local collection = game:GetService("CollectionService")
    local root = Instance.new("Folder")
    local p = Instance.new("Part")
    p.Parent = root
    collection:AddTag(p, "Mixed5")
    p:SetAttribute("Power", 50)
    local c = root:Clone()
    local cp = c:FindFirstChildOfClass("Part")
    assert(cp ~= nil)
    assert(cp:GetAttribute("Power") == 50)
    assert(collection:HasTag(cp, "Mixed5"))
    c:Destroy()
    root:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
