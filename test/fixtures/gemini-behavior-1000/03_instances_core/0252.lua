local success = pcall(function()
    local p = Instance.new("Part")
    p.Size = Vector3.new(7, 8, 9)
    p.Position = Vector3.new(6, 12, -6)
    p.Anchored = true
    assert(p.Size == Vector3.new(7, 8, 9))
    assert(p.Position == Vector3.new(6, 12, -6))
    assert(p.Anchored == true)
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
