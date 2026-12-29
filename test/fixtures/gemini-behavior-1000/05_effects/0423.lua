local success = pcall(function()
    local x = Instance.new("ParticleEmitter")
    x.Rate = 13
    x.Speed = NumberRange.new(3, 5)
    x.Lifetime = NumberRange.new(1.3, 2.3)
    assert(x.Rate == 13)
    assert(x.Speed.Min == 3 and x.Speed.Max == 5)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
