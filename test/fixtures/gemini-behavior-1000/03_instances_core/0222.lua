local success = pcall(function()
    local p = Instance.new("Part")
    p.Size = Vector3.new(4, 5, 6)
    p.Position = Vector3.new(3, 6, -3)
    p.Anchored = true
    assert(p.Size == Vector3.new(4, 5, 6))
    assert(p.Position == Vector3.new(3, 6, -3))
    assert(p.Anchored == true)
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
