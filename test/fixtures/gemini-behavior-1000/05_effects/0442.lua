local success = pcall(function()
    local x = Instance.new("Smoke")
    x.Opacity = 0.25
    x.RiseVelocity = 5
    x.Size = 6
    assert(math.abs(x.Opacity - 0.25) < 1e-6)
    assert(x.RiseVelocity == 5)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
