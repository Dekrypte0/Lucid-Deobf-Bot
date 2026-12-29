local success = pcall(function()
    local x = Instance.new("ParticleEmitter")
    x.Rate = 11
    x.Speed = NumberRange.new(1, 3)
    x.Lifetime = NumberRange.new(1.1, 2.1)
    assert(x.Rate == 11)
    assert(x.Speed.Min == 1 and x.Speed.Max == 3)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
