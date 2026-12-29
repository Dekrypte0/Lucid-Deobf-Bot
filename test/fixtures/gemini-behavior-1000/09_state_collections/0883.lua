local success = pcall(function()
    local x = Instance.new("Part")
    x:SetAttribute("N", 9)
    x:SetAttribute("S", "v9")
    x:SetAttribute("V", Vector3.new(9, 10, 11))
    assert(x:GetAttribute("N") == 9)
    assert(x:GetAttribute("S") == "v9")
    assert(x:GetAttribute("V") == Vector3.new(9, 10, 11))
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
