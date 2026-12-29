local success = pcall(function()
    local p = Instance.new("Part")
    p.Size = Vector3.new(2, 3, 4)
    p.Position = Vector3.new(1, 2, -1)
    p.Anchored = true
    assert(p.Size == Vector3.new(2, 3, 4))
    assert(p.Position == Vector3.new(1, 2, -1))
    assert(p.Anchored == true)
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
