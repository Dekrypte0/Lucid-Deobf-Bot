local success = pcall(function()
    local x = Instance.new("Smoke")
    x.Opacity = 0.45
    x.RiseVelocity = 9
    x.Size = 10
    assert(math.abs(x.Opacity - 0.45) < 1e-6)
    assert(x.RiseVelocity == 9)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
