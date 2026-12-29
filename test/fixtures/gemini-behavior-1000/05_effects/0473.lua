local success = pcall(function()
    local x = Instance.new("ParticleEmitter")
    x.Rate = 18
    x.Speed = NumberRange.new(8, 10)
    x.Lifetime = NumberRange.new(1.8, 2.8)
    assert(x.Rate == 18)
    assert(x.Speed.Min == 8 and x.Speed.Max == 10)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
