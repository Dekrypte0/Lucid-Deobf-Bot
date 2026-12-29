local success = pcall(function()
    local x = Instance.new("Part")
    x:SetAttribute("N", 7)
    x:SetAttribute("S", "v7")
    x:SetAttribute("V", Vector3.new(7, 8, 9))
    assert(x:GetAttribute("N") == 7)
    assert(x:GetAttribute("S") == "v7")
    assert(x:GetAttribute("V") == Vector3.new(7, 8, 9))
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
