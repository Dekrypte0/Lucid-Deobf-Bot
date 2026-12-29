local success = pcall(function()
    local p = Instance.new("Part")
    p.Size = Vector3.new(11, 12, 13)
    p.Position = Vector3.new(10, 20, -10)
    p.Anchored = true
    assert(p.Size == Vector3.new(11, 12, 13))
    assert(p.Position == Vector3.new(10, 20, -10))
    assert(p.Anchored == true)
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
