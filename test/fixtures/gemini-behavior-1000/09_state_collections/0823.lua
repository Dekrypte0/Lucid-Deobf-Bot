local success = pcall(function()
    local x = Instance.new("Part")
    x:SetAttribute("N", 3)
    x:SetAttribute("S", "v3")
    x:SetAttribute("V", Vector3.new(3, 4, 5))
    assert(x:GetAttribute("N") == 3)
    assert(x:GetAttribute("S") == "v3")
    assert(x:GetAttribute("V") == Vector3.new(3, 4, 5))
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
