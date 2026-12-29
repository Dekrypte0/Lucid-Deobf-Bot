local success = pcall(function()
    local x = Instance.new("ParticleEmitter")
    x.Rate = 17
    x.Speed = NumberRange.new(7, 9)
    x.Lifetime = NumberRange.new(1.7, 2.7)
    assert(x.Rate == 17)
    assert(x.Speed.Min == 7 and x.Speed.Max == 9)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
