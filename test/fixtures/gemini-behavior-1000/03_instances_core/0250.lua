local success = pcall(function()
    local p = Instance.new("Part")
    p:SetAttribute("A", 5)
    p:SetAttribute("B", "x5")
    local attrs = p:GetAttributes()
    assert(attrs.A == 5)
    assert(attrs.B == "x5")
    p:SetAttribute("A", nil)
    assert(p:GetAttribute("A") == nil)
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
