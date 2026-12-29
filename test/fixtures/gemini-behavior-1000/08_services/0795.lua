local success = pcall(function()
    local c = game:GetService("CollectionService")
    local a = Instance.new("Folder")
    local b = Instance.new("Folder")
    local tag = "Group10"
    c:AddTag(a, tag)
    c:AddTag(b, tag)
    local tagged = c:GetTagged(tag)
    local foundA, foundB = false, false
    for _, x in ipairs(tagged) do
        if x == a then foundA = true end
        if x == b then foundB = true end
    end
    assert(foundA and foundB)
    a:Destroy()
    b:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
