local success = pcall(function()
    local x = Instance.new("Part")
    x:SetAttribute("N", 6)
    x:SetAttribute("S", "v6")
    x:SetAttribute("V", Vector3.new(6, 7, 8))
    assert(x:GetAttribute("N") == 6)
    assert(x:GetAttribute("S") == "v6")
    assert(x:GetAttribute("V") == Vector3.new(6, 7, 8))
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
