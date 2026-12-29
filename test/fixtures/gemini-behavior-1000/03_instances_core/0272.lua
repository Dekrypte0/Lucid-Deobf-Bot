local success = pcall(function()
    local p = Instance.new("Part")
    p.Size = Vector3.new(9, 10, 11)
    p.Position = Vector3.new(8, 16, -8)
    p.Anchored = true
    assert(p.Size == Vector3.new(9, 10, 11))
    assert(p.Position == Vector3.new(8, 16, -8))
    assert(p.Anchored == true)
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
