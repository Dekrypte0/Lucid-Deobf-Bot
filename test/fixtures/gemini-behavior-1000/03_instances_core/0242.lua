local success = pcall(function()
    local p = Instance.new("Part")
    p.Size = Vector3.new(6, 7, 8)
    p.Position = Vector3.new(5, 10, -5)
    p.Anchored = true
    assert(p.Size == Vector3.new(6, 7, 8))
    assert(p.Position == Vector3.new(5, 10, -5))
    assert(p.Anchored == true)
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
