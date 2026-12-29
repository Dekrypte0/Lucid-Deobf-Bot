local success = pcall(function()
    local x = Instance.new("Part")
    x:SetAttribute("N", 4)
    x:SetAttribute("S", "v4")
    x:SetAttribute("V", Vector3.new(4, 5, 6))
    assert(x:GetAttribute("N") == 4)
    assert(x:GetAttribute("S") == "v4")
    assert(x:GetAttribute("V") == Vector3.new(4, 5, 6))
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
