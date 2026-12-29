local success = pcall(function()
    local x = Instance.new("Part")
    x:SetAttribute("N", 1)
    x:SetAttribute("S", "v1")
    x:SetAttribute("V", Vector3.new(1, 2, 3))
    assert(x:GetAttribute("N") == 1)
    assert(x:GetAttribute("S") == "v1")
    assert(x:GetAttribute("V") == Vector3.new(1, 2, 3))
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
