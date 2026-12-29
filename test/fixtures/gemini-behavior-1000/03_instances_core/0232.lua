local success = pcall(function()
    local p = Instance.new("Part")
    p.Size = Vector3.new(5, 6, 7)
    p.Position = Vector3.new(4, 8, -4)
    p.Anchored = true
    assert(p.Size == Vector3.new(5, 6, 7))
    assert(p.Position == Vector3.new(4, 8, -4))
    assert(p.Anchored == true)
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
