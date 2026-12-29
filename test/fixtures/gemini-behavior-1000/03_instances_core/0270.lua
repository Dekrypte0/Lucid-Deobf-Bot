local success = pcall(function()
    local p = Instance.new("Part")
    p:SetAttribute("A", 7)
    p:SetAttribute("B", "x7")
    local attrs = p:GetAttributes()
    assert(attrs.A == 7)
    assert(attrs.B == "x7")
    p:SetAttribute("A", nil)
    assert(p:GetAttribute("A") == nil)
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
