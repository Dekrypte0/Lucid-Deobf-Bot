local success = pcall(function()
    local x = Instance.new("Part")
    x:SetAttribute("N", 10)
    x:SetAttribute("S", "v10")
    x:SetAttribute("V", Vector3.new(10, 11, 12))
    assert(x:GetAttribute("N") == 10)
    assert(x:GetAttribute("S") == "v10")
    assert(x:GetAttribute("V") == Vector3.new(10, 11, 12))
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
