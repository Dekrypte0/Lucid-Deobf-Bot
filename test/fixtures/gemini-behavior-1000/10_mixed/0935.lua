local success = pcall(function()
    local collection = game:GetService("CollectionService")
    local root = Instance.new("Folder")
    local p = Instance.new("Part")
    p.Parent = root
    collection:AddTag(p, "Mixed4")
    p:SetAttribute("Power", 40)
    local c = root:Clone()
    local cp = c:FindFirstChildOfClass("Part")
    assert(cp ~= nil)
    assert(cp:GetAttribute("Power") == 40)
    assert(collection:HasTag(cp, "Mixed4"))
    c:Destroy()
    root:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
