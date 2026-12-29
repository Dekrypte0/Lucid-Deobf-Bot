local success = pcall(function()
    local x = Instance.new("Smoke")
    x.Opacity = 0.35
    x.RiseVelocity = 7
    x.Size = 8
    assert(math.abs(x.Opacity - 0.35) < 1e-6)
    assert(x.RiseVelocity == 7)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
