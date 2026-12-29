local success = pcall(function()
    local x = Instance.new("ParticleEmitter")
    x.Rate = 14
    x.Speed = NumberRange.new(4, 6)
    x.Lifetime = NumberRange.new(1.4, 2.4)
    assert(x.Rate == 14)
    assert(x.Speed.Min == 4 and x.Speed.Max == 6)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
