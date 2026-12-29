local success = pcall(function()
    local collection = game:GetService("CollectionService")
    local root = Instance.new("Folder")
    local p = Instance.new("Part")
    p.Parent = root
    collection:AddTag(p, "Mixed6")
    p:SetAttribute("Power", 60)
    local c = root:Clone()
    local cp = c:FindFirstChildOfClass("Part")
    assert(cp ~= nil)
    assert(cp:GetAttribute("Power") == 60)
    assert(collection:HasTag(cp, "Mixed6"))
    c:Destroy()
    root:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
