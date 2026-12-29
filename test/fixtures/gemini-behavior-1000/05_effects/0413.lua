local success = pcall(function()
    local x = Instance.new("ParticleEmitter")
    x.Rate = 12
    x.Speed = NumberRange.new(2, 4)
    x.Lifetime = NumberRange.new(1.2, 2.2)
    assert(x.Rate == 12)
    assert(x.Speed.Min == 2 and x.Speed.Max == 4)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
