local success = pcall(function()
    local p = Instance.new("Part")
    p:SetAttribute("A", 4)
    p:SetAttribute("B", "x4")
    local attrs = p:GetAttributes()
    assert(attrs.A == 4)
    assert(attrs.B == "x4")
    p:SetAttribute("A", nil)
    assert(p:GetAttribute("A") == nil)
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
