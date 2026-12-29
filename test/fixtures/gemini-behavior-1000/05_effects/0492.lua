local success = pcall(function()
    local x = Instance.new("Smoke")
    x.Opacity = 0.50
    x.RiseVelocity = 10
    x.Size = 11
    assert(math.abs(x.Opacity - 0.50) < 1e-6)
    assert(x.RiseVelocity == 10)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
