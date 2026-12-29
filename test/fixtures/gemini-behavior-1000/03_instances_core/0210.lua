local success = pcall(function()
    local p = Instance.new("Part")
    p:SetAttribute("A", 1)
    p:SetAttribute("B", "x1")
    local attrs = p:GetAttributes()
    assert(attrs.A == 1)
    assert(attrs.B == "x1")
    p:SetAttribute("A", nil)
    assert(p:GetAttribute("A") == nil)
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
