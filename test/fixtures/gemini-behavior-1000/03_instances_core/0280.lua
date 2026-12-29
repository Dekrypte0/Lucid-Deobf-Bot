local success = pcall(function()
    local p = Instance.new("Part")
    p:SetAttribute("A", 8)
    p:SetAttribute("B", "x8")
    local attrs = p:GetAttributes()
    assert(attrs.A == 8)
    assert(attrs.B == "x8")
    p:SetAttribute("A", nil)
    assert(p:GetAttribute("A") == nil)
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
