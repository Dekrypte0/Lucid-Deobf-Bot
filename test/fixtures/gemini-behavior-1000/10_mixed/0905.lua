local success = pcall(function()
    local collection = game:GetService("CollectionService")
    local root = Instance.new("Folder")
    local p = Instance.new("Part")
    p.Parent = root
    collection:AddTag(p, "Mixed1")
    p:SetAttribute("Power", 10)
    local c = root:Clone()
    local cp = c:FindFirstChildOfClass("Part")
    assert(cp ~= nil)
    assert(cp:GetAttribute("Power") == 10)
    assert(collection:HasTag(cp, "Mixed1"))
    c:Destroy()
    root:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
