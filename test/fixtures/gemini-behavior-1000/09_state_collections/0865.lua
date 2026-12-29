local success = pcall(function()
    local p = Instance.new("Part")
    p.Transparency = 0.7
    p.CanCollide = false
    p.CastShadow = true
    local c = p:Clone()
    assert(c.Transparency == p.Transparency)
    assert(c.CanCollide == p.CanCollide)
    assert(c.CastShadow == p.CastShadow)
    c:Destroy()
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
