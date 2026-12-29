local success = pcall(function()
    local p = Instance.new("Part")
    p:SetAttribute("A", 6)
    p:SetAttribute("B", "x6")
    local attrs = p:GetAttributes()
    assert(attrs.A == 6)
    assert(attrs.B == "x6")
    p:SetAttribute("A", nil)
    assert(p:GetAttribute("A") == nil)
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
