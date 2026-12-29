local success = pcall(function()
    local x = Instance.new("Smoke")
    x.Opacity = 0.10
    x.RiseVelocity = 2
    x.Size = 3
    assert(math.abs(x.Opacity - 0.10) < 1e-6)
    assert(x.RiseVelocity == 2)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
