local success = pcall(function()
    local x = Instance.new("Smoke")
    x.Opacity = 0.15
    x.RiseVelocity = 3
    x.Size = 4
    assert(math.abs(x.Opacity - 0.15) < 1e-6)
    assert(x.RiseVelocity == 3)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
