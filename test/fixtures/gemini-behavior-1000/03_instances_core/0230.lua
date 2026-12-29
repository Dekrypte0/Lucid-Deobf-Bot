local success = pcall(function()
    local p = Instance.new("Part")
    p:SetAttribute("A", 3)
    p:SetAttribute("B", "x3")
    local attrs = p:GetAttributes()
    assert(attrs.A == 3)
    assert(attrs.B == "x3")
    p:SetAttribute("A", nil)
    assert(p:GetAttribute("A") == nil)
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
