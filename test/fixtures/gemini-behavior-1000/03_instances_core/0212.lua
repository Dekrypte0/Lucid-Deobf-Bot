local success = pcall(function()
    local p = Instance.new("Part")
    p.Size = Vector3.new(3, 4, 5)
    p.Position = Vector3.new(2, 4, -2)
    p.Anchored = true
    assert(p.Size == Vector3.new(3, 4, 5))
    assert(p.Position == Vector3.new(2, 4, -2))
    assert(p.Anchored == true)
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
