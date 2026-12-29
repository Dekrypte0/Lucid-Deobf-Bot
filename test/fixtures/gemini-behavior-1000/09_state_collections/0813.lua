local success = pcall(function()
    local x = Instance.new("Part")
    x:SetAttribute("N", 2)
    x:SetAttribute("S", "v2")
    x:SetAttribute("V", Vector3.new(2, 3, 4))
    assert(x:GetAttribute("N") == 2)
    assert(x:GetAttribute("S") == "v2")
    assert(x:GetAttribute("V") == Vector3.new(2, 3, 4))
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
