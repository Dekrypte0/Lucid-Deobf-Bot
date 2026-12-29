local success = pcall(function()
    local c = game:GetService("CollectionService")
    local x = Instance.new("Folder")
    local tag = "BehaviorTag10"
    c:AddTag(x, tag)
    assert(c:HasTag(x, tag))
    local tags = c:GetTags(x)
    local found = false
    for _, name in ipairs(tags) do if name == tag then found = true end end
    assert(found)
    c:RemoveTag(x, tag)
    assert(not c:HasTag(x, tag))
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
