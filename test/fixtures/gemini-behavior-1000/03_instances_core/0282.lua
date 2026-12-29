local success = pcall(function()
    local p = Instance.new("Part")
    p.Size = Vector3.new(10, 11, 12)
    p.Position = Vector3.new(9, 18, -9)
    p.Anchored = true
    assert(p.Size == Vector3.new(10, 11, 12))
    assert(p.Position == Vector3.new(9, 18, -9))
    assert(p.Anchored == true)
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
