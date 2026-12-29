local success = pcall(function()
    local p = Instance.new("Part")
    p:SetAttribute("A", 10)
    p:SetAttribute("B", "x10")
    local attrs = p:GetAttributes()
    assert(attrs.A == 10)
    assert(attrs.B == "x10")
    p:SetAttribute("A", nil)
    assert(p:GetAttribute("A") == nil)
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
