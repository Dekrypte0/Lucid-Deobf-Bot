local success = pcall(function()
    local x = Instance.new("Smoke")
    x.Opacity = 0.30
    x.RiseVelocity = 6
    x.Size = 7
    assert(math.abs(x.Opacity - 0.30) < 1e-6)
    assert(x.RiseVelocity == 6)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
