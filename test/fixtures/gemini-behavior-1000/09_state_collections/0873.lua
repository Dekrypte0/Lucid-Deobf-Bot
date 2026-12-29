local success = pcall(function()
    local x = Instance.new("Part")
    x:SetAttribute("N", 8)
    x:SetAttribute("S", "v8")
    x:SetAttribute("V", Vector3.new(8, 9, 10))
    assert(x:GetAttribute("N") == 8)
    assert(x:GetAttribute("S") == "v8")
    assert(x:GetAttribute("V") == Vector3.new(8, 9, 10))
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
