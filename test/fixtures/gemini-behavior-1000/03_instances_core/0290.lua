local success = pcall(function()
    local p = Instance.new("Part")
    p:SetAttribute("A", 9)
    p:SetAttribute("B", "x9")
    local attrs = p:GetAttributes()
    assert(attrs.A == 9)
    assert(attrs.B == "x9")
    p:SetAttribute("A", nil)
    assert(p:GetAttribute("A") == nil)
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
