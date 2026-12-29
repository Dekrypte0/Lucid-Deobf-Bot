local success = pcall(function()
    local p = Instance.new("Part")
    p.Size = Vector3.new(8, 9, 10)
    p.Position = Vector3.new(7, 14, -7)
    p.Anchored = true
    assert(p.Size == Vector3.new(8, 9, 10))
    assert(p.Position == Vector3.new(7, 14, -7))
    assert(p.Anchored == true)
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
