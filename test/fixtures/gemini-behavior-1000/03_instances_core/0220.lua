local success = pcall(function()
    local p = Instance.new("Part")
    p:SetAttribute("A", 2)
    p:SetAttribute("B", "x2")
    local attrs = p:GetAttributes()
    assert(attrs.A == 2)
    assert(attrs.B == "x2")
    p:SetAttribute("A", nil)
    assert(p:GetAttribute("A") == nil)
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
