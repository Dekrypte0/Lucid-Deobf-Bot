local success = pcall(function()
    local x = Instance.new("ParticleEmitter")
    x.Rate = 16
    x.Speed = NumberRange.new(6, 8)
    x.Lifetime = NumberRange.new(1.6, 2.6)
    assert(x.Rate == 16)
    assert(x.Speed.Min == 6 and x.Speed.Max == 8)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
