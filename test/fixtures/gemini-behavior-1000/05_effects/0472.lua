local success = pcall(function()
    local x = Instance.new("Smoke")
    x.Opacity = 0.40
    x.RiseVelocity = 8
    x.Size = 9
    assert(math.abs(x.Opacity - 0.40) < 1e-6)
    assert(x.RiseVelocity == 8)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
