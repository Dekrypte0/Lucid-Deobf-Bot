local success = pcall(function()
    local x = Instance.new("Part")
    x:SetAttribute("N", 5)
    x:SetAttribute("S", "v5")
    x:SetAttribute("V", Vector3.new(5, 6, 7))
    assert(x:GetAttribute("N") == 5)
    assert(x:GetAttribute("S") == "v5")
    assert(x:GetAttribute("V") == Vector3.new(5, 6, 7))
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
