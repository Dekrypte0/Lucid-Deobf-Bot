local success = pcall(function()
    local p = Instance.new("Part")
    p.Name = "Original8"
    p:SetAttribute("Index", 8)
    p:SetAttribute("Flag", true)
    local c = p:Clone()
    assert(c ~= p)
    assert(c.Name == p.Name)
    assert(c:GetAttribute("Index") == 8)
    assert(c:GetAttribute("Flag") == true)
    c:Destroy()
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
