local success = pcall(function()
    local x = Instance.new("ParticleEmitter")
    x.Rate = 20
    x.Speed = NumberRange.new(10, 12)
    x.Lifetime = NumberRange.new(2.0, 3.0)
    assert(x.Rate == 20)
    assert(x.Speed.Min == 10 and x.Speed.Max == 12)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
